import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WebSocketServer, type WebSocket } from 'ws';

import type {
  ControlPlanePort,
  Gate1ValidationRequest,
  PolicyEvaluationRequest,
  ReadOnlyContextGraphPort,
  RedButtonCommand,
  RemediationSagaSignalRequest,
} from '../contracts/ports.ts';
import {
  ACTIVE_APPLY_PHASES,
  SreStreamEventSchema,
  type AtomicActuationCheckRequest,
  type SreStreamEvent,
  type TerraformPatchApplyRequest,
  type TerraformPatchPreviewRequest,
} from '../contracts/index.ts';
import type { RuntimeStateStore } from '../control-plane/runtimeStateStore.ts';
import { SpecHost } from './specHost.ts';
import { TelemetryCollector } from './telemetryCollector.ts';
import type { TelemetrySinkPort } from '../contracts/ports.ts';

export const WS_IDLE_MS = 10 * 60 * 1000;
export const TICKET_TTL_MS = 60_000;
export const RUNTIME_PREFIX = '/api/runtime';

const GRAPH_METHODS = [
  'query_otel_error_spans',
  'query_service_metrics_and_k8s',
  'query_recent_deployments_and_prs',
  'query_ci_pipeline_run',
  'diff_orbit_symbol_across_commits',
  'query_service_constraints_and_jira',
  'read_operational_runbook',
  'describe_graph_ontology',
  'expand_node_neighborhood',
  'inspect_linked_code_and_iac',
  'query_trace_attribute_diff_and_exemplar',
] as const;

const WEBHOOK_MAX_BYTES = 256 * 1024;
const WEBHOOK_RPS = 10;
const ACTIVE_PHASE_SET = new Set<string>(ACTIVE_APPLY_PHASES);

const ENTRY_AGENTS = [
  { name: 'sre_loop_small', primary: true, model: 'vertex_mistral_small_us' },
  { name: 'sre_loop_hybrid', primary: true, model: 'vertex_mistral_small_eu' },
  { name: 'sre_loop_frontier', primary: true, model: 'vertex_gemini_pro' },
] as const;

export interface HttpWsServerDeps {
  readonly graph?: ReadOnlyContextGraphPort;
  readonly controlPlane?: ControlPlanePort;
  readonly telemetry?: TelemetrySinkPort;
  readonly telemetryCollector?: TelemetryCollector;
  readonly specHost?: SpecHost;
  readonly store?: RuntimeStateStore;
  readonly env?: NodeJS.ProcessEnv;
  readonly idleMs?: number;
  readonly token?: string;
}

interface HttpThread {
  id: string;
  agentId: string;
  userId: string | null;
  createdAt: number;
  metadata: Record<string, unknown>;
}

interface Ticket {
  threadId: string;
  expiresAt: number;
  used: boolean;
}

interface IncidentRun {
  run_id: string;
  mode: string;
  phase: 'RECEIVED';
}

interface IncidentRecord {
  idempotencyKey: string;
  presetId: string | null;
  policyPack: string | null;
  runs: IncidentRun[];
  createdAt: string;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, 'payload_too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, maxBytes = 1_000_000): Promise<unknown> {
  const body = await readBody(req, maxBytes);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

function webhookSecret(source: string, env: NodeJS.ProcessEnv): string | undefined {
  const key = `WEBHOOK_SECRET_${source.replace(/-/g, '_').toUpperCase()}`;
  const value = env[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function verifyGitlabToken(header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(secret, 'utf8');
  const received = Buffer.from(header, 'utf8');
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length);
}

function nowMicros(): number {
  return Date.now() * 1000;
}

const DEMO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WEB_ROOT = join(DEMO_ROOT, 'dist/web');

export function createHttpWsServer(deps: HttpWsServerDeps = {}) {
  const token = deps.token ?? randomBytes(16).toString('hex');
  const idleMs = deps.idleMs ?? WS_IDLE_MS;
  const telemetry = deps.telemetryCollector ?? new TelemetryCollector(deps.telemetry);
  const specHost = deps.specHost ?? new SpecHost({ telemetry, env: deps.env });
  // Coordinator control-plane POSTs need the same demo bearer the HTTP layer minted.
  specHost.setInstanceEnv('DEMO_BEARER_TOKEN', token);
  if (!specHost.instanceValue('CONTROL_PLANE_BASE_URL')) {
    const base = deps.env?.CONTROL_PLANE_BASE_URL ?? process.env.CONTROL_PLANE_BASE_URL;
    if (base) specHost.setInstanceEnv('CONTROL_PLANE_BASE_URL', base);
  }
  const threads = new Map<string, HttpThread>();
  const tickets = new Map<string, Ticket>();
  const incidents = new Map<string, IncidentRecord>();
  const events = new Map<string, SreStreamEvent[]>();
  const eventSeq = new Map<string, number>();
  const sockets = new Map<string, Set<WebSocket>>();
  const webhookBuckets = new Map<string, { windowStartMs: number; count: number }>();
  const env = deps.env ?? process.env;

  function latestPhase(runId: string): string | null {
    const list = events.get(runId) ?? [];
    let phase: string | null = null;
    for (const item of list) {
      if (item.event === 'stage_changed' && 'to_phase' in item) {
        phase = String((item as { to_phase: string }).to_phase);
      }
    }
    return phase;
  }

  async function anyRunInActiveApplyPhase(): Promise<boolean> {
    for (const runId of events.keys()) {
      const phase = latestPhase(runId);
      if (phase && ACTIVE_PHASE_SET.has(phase)) return true;
    }
    if (deps.store) {
      const runIds = await deps.store.listRunIds();
      for (const runId of runIds) {
        const stored = await deps.store.listIncidentEvents(runId);
        let phase: string | null = null;
        for (const item of stored) {
          if (item.event === 'stage_changed') phase = item.to_phase;
        }
        if (phase && ACTIVE_PHASE_SET.has(phase)) return true;
      }
    }
    return false;
  }

  function allowWebhook(source: string): boolean {
    const now = Date.now();
    const bucket = webhookBuckets.get(source) ?? { windowStartMs: now, count: 0 };
    if (now - bucket.windowStartMs >= 1000) {
      bucket.windowStartMs = now;
      bucket.count = 0;
    }
    bucket.count += 1;
    webhookBuckets.set(source, bucket);
    return bucket.count <= WEBHOOK_RPS;
  }

  function nextSeq(runId: string): number {
    const listMax = (events.get(runId) ?? []).reduce((max, event) => Math.max(max, event.seq), -1);
    // ingestTick increments run.seq before onEvent remaps it, so that value is
    // this tick's reservation, not a seq already stored on the incident log.
    const telem = (telemetry.getRun(runId)?.seq ?? 0) - 1;
    const counter = eventSeq.get(runId) ?? -1;
    const seq = Math.max(listMax, telem, counter) + 1;
    eventSeq.set(runId, seq);
    return seq;
  }

  function threadIdForRun(runId: string): string | undefined {
    for (const id of threads.keys()) {
      if (specHost.getThread(id)?.runId === runId) return id;
    }
    return undefined;
  }

  function persistRun(runId: string, event: SreStreamEvent): Promise<void> {
    const bind = deps.store && deps.graph
      ? deps.graph.getSnapshotMetadata().then((meta) => {
        if (!meta.generation_id || !deps.store) return undefined;
        return deps.store.bindRunGeneration(runId, meta.generation_id);
      })
      : Promise.resolve();
    return bind.then(() => {
      if (!deps.telemetry) return undefined;
      return deps.telemetry.emitIncidentEvent(event);
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'run persist failed';
      process.stderr.write(`telemetry sink: ${message}\n`);
    });
  }

  function publishEvent(event: SreStreamEvent, threadId?: string): void {
    const list = events.get(event.run_id) ?? [];
    list.push(event);
    events.set(event.run_id, list);
    eventSeq.set(event.run_id, Math.max(eventSeq.get(event.run_id) ?? 0, event.seq));
    const frame = { type: 'event', event };
    const target = threadId ?? threadIdForRun(event.run_id);
    if (target) {
      broadcast(target, frame);
      return;
    }
    for (const [id] of threads) broadcast(id, frame);
  }

  function publishFromEmit(info: {
    readonly threadId: string;
    readonly runId: string;
    readonly event: string;
    readonly data: unknown;
  }): void {
    const data = asRecord(info.data);
    const candidate = {
      event: info.event,
      run_id: info.runId,
      at: new Date().toISOString(),
      seq: nextSeq(info.runId),
      ...data,
    };
    const parsed = SreStreamEventSchema.safeParse(candidate);
    if (!parsed.success) {
      process.stderr.write(`emit drop ${info.event}: ${parsed.error.message}\n`);
      return;
    }
    publishEvent(parsed.data, info.threadId);
    void persistRun(parsed.data.run_id, parsed.data);
  }

  specHost.setOnEmit(publishFromEmit);
  telemetry.setOnEvent((event) => {
    // Remap onto the shared per-run seq so telemetry ticks never collide with
    // stage/specialist emits in incident_events (UNIQUE run_id, seq).
    const sequenced = { ...event, seq: nextSeq(event.run_id) };
    publishEvent(sequenced, threadIdForRun(event.run_id));
    void persistRun(sequenced.run_id, sequenced);
  });

  const server = createServer((req, res) => {
    void onRequest(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : 'error';
      sendJson(res, status, { error: message });
    });
  });
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const match = url.pathname.match(/^\/api\/runtime\/threads\/([^/]+)\/stream$/);
    const threadId = match?.[1];
    if (!threadId || !threads.has(threadId)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const ticketId = url.searchParams.get('ticket');
    const ticket = ticketId ? tickets.get(ticketId) : undefined;
    const fresh = ticket !== undefined && !ticket.used && ticket.threadId === threadId && ticket.expiresAt > Date.now();
    if (!ticket || !fresh) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    ticket.used = true;
    wss.handleUpgrade(req, socket, head, (ws) => {
      bindSocket(ws, threadId, url);
    });
  });

  function requireBearer(req: IncomingMessage): void {
    if (bearer(req) !== token) throw new HttpError(401, 'unauthorized');
  }

  function requireControlPlane(): ControlPlanePort {
    if (!deps.controlPlane) throw new HttpError(503, 'control_plane_unavailable');
    return deps.controlPlane;
  }

  function broadcast(threadId: string, frame: unknown): void {
    const payload = JSON.stringify(frame);
    for (const socket of sockets.get(threadId) ?? []) {
      if (socket.readyState === socket.OPEN) socket.send(payload);
    }
  }

  function bindSocket(ws: WebSocket, threadId: string, url: URL): void {
    const set = sockets.get(threadId) ?? new Set<WebSocket>();
    set.add(ws);
    sockets.set(threadId, set);
    const depth = Number(url.searchParams.get('depth') ?? '0');
    const includeSilent = url.searchParams.get('includeSilent') === 'true';
    let timer = setTimeout(() => ws.close(1000, 'idle'), idleMs);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ws.close(1000, 'idle'), idleMs);
    };
    ws.on('message', () => reset());
    ws.on('close', () => {
      clearTimeout(timer);
      set.delete(ws);
    });
    void specHost.getThread(threadId)?.status().then((status) => {
      ws.send(JSON.stringify({ type: 'thread_status', status }));
    });
    void specHost.getThread(threadId)?.getMessages({ includeSilent: true }).then((result) => {
      for (const message of result.messages) {
        const messageDepth = message.depth ?? 0;
        if (messageDepth > depth) continue;
        if (message.silent && !includeSilent) continue;
        ws.send(JSON.stringify({ type: 'message_data', message }));
      }
    });
    const runId = specHost.getThread(threadId)?.runId;
    if (runId) {
      for (const event of events.get(runId) ?? []) {
        ws.send(JSON.stringify({ type: 'event', event }));
      }
    }
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && (path === '/healthz' || path === '/healthz/ready')) {
      sendJson(res, 200, {
        ready: true,
        providers: ['vertex_mistral_small_us', 'vertex_mistral_small_eu', 'vertex_gemini_pro'],
        graph: Boolean(deps.graph),
        control_plane: Boolean(deps.controlPlane),
      });
      return;
    }
    if (method === 'GET' && path === '/api/demo/config') {
      const presets = deps.controlPlane?.listScenarioPresets
        ? await deps.controlPlane.listScenarioPresets()
        : [];
      const enriched = [];
      for (const preset of presets) {
        let killSwitchAfterMs: number | null = null;
        const yamlPath = preset.id === 'preset_a'
          ? 'scenarios/preset-a-pgbouncer.yaml'
          : preset.id === 'preset_b'
            ? 'scenarios/preset-b-stateful-iam.yaml'
            : preset.id === 'preset_c'
              ? 'scenarios/preset-c-kill-switch.yaml'
              : preset.id === 'preset_d'
                ? 'scenarios/preset-d-terraform-redis.yaml'
                : null;
        if (yamlPath && deps.controlPlane?.loadScenarioYaml) {
          try {
            const loaded = await deps.controlPlane.loadScenarioYaml(yamlPath);
            killSwitchAfterMs = loaded.scenario.spec.killSwitchAfterMs ?? null;
          } catch {
            killSwitchAfterMs = preset.id === 'preset_c' ? 120 : null;
          }
        } else if (preset.id === 'preset_c') {
          killSwitchAfterMs = 120;
        }
        enriched.push({ ...preset, killSwitchAfterMs });
      }
      let generation_id: string | null = null;
      if (deps.graph) {
        try {
          const meta = await deps.graph.getSnapshotMetadata();
          generation_id = meta.generation_id ?? null;
        } catch {
          generation_id = null;
        }
      }
      sendJson(res, 200, {
        token,
        runtime_prefix: RUNTIME_PREFIX,
        websocket_idle_ms: idleMs,
        ticket_ttl_seconds: TICKET_TTL_MS / 1000,
        modes: ['small', 'hybrid', 'frontier'],
        policy_packs: ['v1-level2-default', 'v2-level3-reversible'],
        providers: ['vertex_mistral_small_us', 'vertex_mistral_small_eu', 'vertex_gemini_pro'],
        cluster_mutations: 0,
        presets: enriched,
        context_generation_id: generation_id,
      });
      return;
    }
    const ingestHealth = path === '/api/ingest/health';
    if (method === 'GET' && ingestHealth) {
      const quarantine = deps.controlPlane?.listQuarantinedEvents
        ? await deps.controlPlane.listQuarantinedEvents()
        : [];
      sendJson(res, 200, {
        quarantine,
        context_generation_id: env.CONTEXT_GRAPH_SNAPSHOT_DIR ? env.SNAPSHOT_GENERATION ?? null : null,
      });
      return;
    }
    const webhookIngest = path.match(/^\/api\/webhooks\/ingest\/([^/]+)$/);
    if (method === 'POST' && webhookIngest) {
      const source = webhookIngest[1] ?? '';
      const secret = webhookSecret(source, env);
      if (!secret) throw new HttpError(401, 'webhook_secret_unset');
      if (!allowWebhook(source)) throw new HttpError(429, 'rate_limited');
      if (source === 'gitlab') {
        const tokenHeader = req.headers['x-gitlab-token'];
        const tokenValue = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
        if (!verifyGitlabToken(tokenValue, secret)) throw new HttpError(401, 'invalid_signature');
      }
      const raw = await readBody(req, WEBHOOK_MAX_BYTES);
      let payload: unknown = {};
      if (raw.length > 0) {
        try {
          payload = JSON.parse(raw.toString('utf8')) as unknown;
        } catch {
          throw new HttpError(400, 'invalid_json');
        }
      }
      const control = requireControlPlane();
      const deliveryHeader = req.headers['x-github-delivery'] ?? req.headers['x-request-id'];
      const delivery_id = typeof deliveryHeader === 'string'
        ? deliveryHeader
        : Array.isArray(deliveryHeader)
          ? (deliveryHeader[0] ?? randomUUID())
          : randomUUID();
      const result = await control.ingestWebhookEvent?.({
        source,
        delivery_id,
        body: payload,
      });
      if (!result) throw new HttpError(503, 'ingest_unavailable');
      sendJson(res, result.status === 'quarantine' ? 422 : 202, result);
      return;
    }
    if (method === 'POST' && path === '/api/webhooks/incidents') {
      requireBearer(req);
      const body = asRecord(await readJson(req));
      const idempotencyKey = typeof body['idempotencyKey'] === 'string' ? body['idempotencyKey'] : '';
      if (!idempotencyKey) throw new HttpError(400, 'idempotencyKey required');
      const existing = incidents.get(idempotencyKey);
      if (existing) {
        sendJson(res, 202, { accepted: true, idempotencyKey, runs: existing.runs });
        return;
      }
      const modes = Array.isArray(body['modes']) && body['modes'].length > 0
        ? body['modes'].filter((mode): mode is string => typeof mode === 'string')
        : ['small', 'hybrid', 'frontier'];
      const record: IncidentRecord = {
        idempotencyKey,
        presetId: typeof body['presetId'] === 'string' ? body['presetId'] : null,
        policyPack: typeof body['policyPack'] === 'string' ? body['policyPack'] : null,
        createdAt: new Date().toISOString(),
        runs: modes.map((mode) => ({ run_id: randomUUID(), mode, phase: 'RECEIVED' as const })),
      };
      incidents.set(idempotencyKey, record);
      sendJson(res, 202, { accepted: true, idempotencyKey, runs: record.runs });
      return;
    }
    if (method === 'GET' && path === '/api/incidents') {
      sendJson(res, 200, { incidents: [...incidents.values()] });
      return;
    }
    const incidentEvents = path.match(/^\/api\/incidents\/([^/]+)\/events$/);
    if (incidentEvents) {
      const runId = incidentEvents[1] ?? '';
      if (method === 'GET') {
        requireBearer(req);
        sendJson(res, 200, { events: events.get(runId) ?? [] });
        return;
      }
      if (method === 'POST') {
        requireBearer(req);
        const parsed = SreStreamEventSchema.safeParse(await readJson(req));
        if (!parsed.success) throw new HttpError(400, 'invalid_event');
        if (parsed.data.run_id !== runId) throw new HttpError(400, 'run_id_mismatch');
        if (parsed.data.event === 'telemetry_llm_call') await telemetry.ingestTick(parsed.data.tick);
        else publishEvent(parsed.data);
        const ceiling = telemetry.getRun(runId)?.ceiling ?? 'ok';
        sendJson(res, 200, { stored: true, ceiling });
        return;
      }
    }
    if (path === '/api/control-plane/red-button') {
      const control = requireControlPlane();
      if (method === 'GET') {
        sendJson(res, 200, await control.getRedButtonState());
        return;
      }
      if (method === 'POST') {
        requireBearer(req);
        const body = asRecord(await readJson(req));
        const command: RedButtonCommand = {
          actor: typeof body['actor'] === 'string' ? body['actor'] : 'demo',
          reason: typeof body['reason'] === 'string' ? body['reason'] : '',
          run_id: typeof body['run_id'] === 'string' ? body['run_id'] : null,
        };
        const action = body['action'] === 'reset' ? 'reset' : 'trip';
        const state = action === 'reset'
          ? await control.resetRedButton(command)
          : await control.tripRedButton(command);
        if (action === 'trip') {
          if (command.run_id) specHost.transport.abortRegistry.abort({ runId: command.run_id });
          else specHost.transport.abortRegistry.abortAll();
        }
        sendJson(res, 200, state);
        return;
      }
    }
    const graphMatch = path.match(/^\/api\/context-graph\/query\/([^/]+)$/);
    if (method === 'POST' && graphMatch) {
      requireBearer(req);
      if (!deps.graph) throw new HttpError(503, 'context_graph_unavailable');
      const name = graphMatch[1] ?? '';
      if (!(GRAPH_METHODS as readonly string[]).includes(name)) throw new HttpError(404, 'unknown_graph_method');
      const graph = deps.graph;
      const query = (graph as unknown as Record<string, unknown>)[name];
      if (typeof query !== 'function') throw new HttpError(503, 'graph_method_unavailable');
      sendJson(res, 200, await (query as (args: unknown) => Promise<unknown>).call(graph, await readJson(req)));
      return;
    }
    if (method === 'POST' && path === '/api/control-plane/validate-gate1') {
      requireBearer(req);
      const control = requireControlPlane();
      const result = await control.validateCandidatesGate1(await readJson(req) as Gate1ValidationRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && path === '/api/control-plane/evaluate-policy') {
      requireBearer(req);
      const control = requireControlPlane();
      const result = await control.evaluatePolicyStage5(await readJson(req) as PolicyEvaluationRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && path === '/api/control-plane/actuate') {
      requireBearer(req);
      const control = requireControlPlane();
      const result = await control.runAtomicActuationCheck(await readJson(req) as AtomicActuationCheckRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && path === '/api/context-graph/terraform/preview-patch') {
      requireBearer(req);
      const control = requireControlPlane();
      if (!control.previewTerraformPatch) throw new HttpError(503, 'patch_unavailable');
      const result = await control.previewTerraformPatch(
        await readJson(req) as TerraformPatchPreviewRequest,
      );
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && path === '/api/context-graph/terraform/apply-patch') {
      requireBearer(req);
      const control = requireControlPlane();
      if (!control.applyTerraformPatch) throw new HttpError(503, 'patch_unavailable');
      const body = asRecord(await readJson(req));
      const rb = await control.getRedButtonState();
      if (rb.status !== 'ARMED') throw new HttpError(409, 'RED_BUTTON_NOT_ARMED');
      if (body['gate1_status'] !== 'GATE_PASSED') throw new HttpError(409, 'GATE_FAILED');
      if (await anyRunInActiveApplyPhase()) throw new HttpError(409, 'RUN_IN_FLIGHT');
      const meta = deps.graph ? await deps.graph.getSnapshotMetadata() : null;
      const expected = typeof body['expected_snapshot_hash'] === 'string'
        ? body['expected_snapshot_hash']
        : '';
      if (meta && expected && meta.context_snapshot_hash !== expected) {
        throw new HttpError(409, 'SNAPSHOT_MISMATCH');
      }
      const result = await control.applyTerraformPatch(body as TerraformPatchApplyRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && path === '/api/control-plane/remediation-saga/signal') {
      requireBearer(req);
      const control = requireControlPlane();
      if (!control.signalRemediationSaga) throw new HttpError(503, 'temporal_unavailable');
      try {
        await control.signalRemediationSaga(await readJson(req) as RemediationSagaSignalRequest);
        sendJson(res, 200, { signaled: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'signal_failed';
        if (message.includes('TEMPORAL_ADDRESS')) throw new HttpError(503, 'temporal_unavailable');
        throw error;
      }
      return;
    }
    if (method === 'POST' && path === '/api/control-plane/remediation-saga/start') {
      requireBearer(req);
      const control = requireControlPlane();
      if (!control.startRemediationSaga) throw new HttpError(503, 'temporal_unavailable');
      try {
        const handle = await control.startRemediationSaga(
          (await readJson(req)) as Parameters<NonNullable<ControlPlanePort['startRemediationSaga']>>[0],
        );
        sendJson(res, 202, handle);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'start_failed';
        if (message.includes('TEMPORAL_ADDRESS')) throw new HttpError(503, 'temporal_unavailable');
        throw error;
      }
      return;
    }

    if (method === 'POST' && path === `${RUNTIME_PREFIX}/auth/websocket-ticket`) {
      const body = asRecord(await readJson(req));
      const threadId = typeof body['threadId'] === 'string' ? body['threadId'] : '';
      if (!threads.has(threadId)) throw new HttpError(404, 'thread_not_found');
      const ticket = randomUUID();
      tickets.set(ticket, { threadId, expiresAt: Date.now() + TICKET_TTL_MS, used: false });
      sendJson(res, 200, { ticket, expires_in: TICKET_TTL_MS / 1000, thread_id: threadId });
      return;
    }
    if (method === 'GET' && path === `${RUNTIME_PREFIX}/agents`) {
      sendJson(res, 200, { agents: ENTRY_AGENTS });
      return;
    }
    if (path === `${RUNTIME_PREFIX}/threads`) {
      if (method === 'GET') {
        const list = [];
        for (const thread of threads.values()) {
          const status = await specHost.getThread(thread.id)?.status();
          list.push({ ...publicThread(thread), status });
        }
        sendJson(res, 200, { threads: list });
        return;
      }
      if (method === 'POST') {
        const body = asRecord(await readJson(req));
        const agentId = typeof body['agent_id'] === 'string' ? body['agent_id'] : 'sre_loop_small';
        const id = randomUUID();
        const record: HttpThread = {
          id,
          agentId,
          userId: typeof body['user_id'] === 'string' ? body['user_id'] : null,
          createdAt: nowMicros(),
          metadata: asRecord(body['metadata']),
        };
        threads.set(id, record);
        const hostThread = specHost.createThread({
          id,
          agentId,
          userId: record.userId,
          runId: typeof body['run_id'] === 'string' ? body['run_id'] : id,
          executionMode: body['execution_mode'] === 'hybrid' || body['execution_mode'] === 'frontier'
            ? body['execution_mode']
            : 'small',
          arguments: asRecord(body['metadata']),
        });
        // Kick coordinator after response path is ready; WS replay covers early emits.
        void hostThread.runAgent(agentId).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'runAgent failed';
          process.stderr.write(`runAgent ${agentId}: ${message}\n`);
        });
        sendJson(res, 201, { ...publicThread(record), status: await hostThread.status() });
        return;
      }
    }
    const threadMatch = path.match(/^\/api\/runtime\/threads\/([^/]+)$/);
    if (threadMatch) {
      const threadId = threadMatch[1] ?? '';
      const thread = threads.get(threadId);
      if (!thread) throw new HttpError(404, 'thread_not_found');
      if (method === 'GET') {
        sendJson(res, 200, { ...publicThread(thread), status: await specHost.requireThread(threadId).status() });
        return;
      }
      if (method === 'PATCH') {
        const body = asRecord(await readJson(req));
        thread.metadata = { ...thread.metadata, ...asRecord(body['metadata']) };
        if (typeof body['agent_id'] === 'string') thread.agentId = body['agent_id'];
        sendJson(res, 200, publicThread(thread));
        return;
      }
      if (method === 'DELETE') {
        threads.delete(threadId);
        specHost.stop(threadId);
        sendJson(res, 200, { deleted: true });
        return;
      }
    }
    const messagesMatch = path.match(/^\/api\/runtime\/threads\/([^/]+)\/messages$/);
    if (messagesMatch) {
      const threadId = messagesMatch[1] ?? '';
      if (!threads.has(threadId)) throw new HttpError(404, 'thread_not_found');
      const hostThread = specHost.requireThread(threadId);
      if (method === 'GET') {
        const includeSilent = url.searchParams.get('includeSilent') === 'true';
        sendJson(res, 200, await hostThread.getMessages({ includeSilent }));
        return;
      }
      if (method === 'POST') {
        const body = asRecord(await readJson(req));
        const decision = body['decision'];
        const content = typeof body['content'] === 'string'
          ? body['content']
          : JSON.stringify({
            decision,
            actor: body['actor'],
            proposalHash: body['proposalHash'],
          });
        const metadata = {
          ...asRecord(body['metadata']),
          ...(typeof decision === 'string' ? { decision, actor: body['actor'], proposalHash: body['proposalHash'] } : {}),
        };
        const message = await specHost.acceptHumanMessage(threadId, { content, metadata });
        broadcast(threadId, { type: 'message_data', message });
        sendJson(res, 201, message);
        return;
      }
    }
    const deleteMessage = path.match(/^\/api\/runtime\/threads\/([^/]+)\/messages\/([^/]+)$/);
    if (method === 'DELETE' && deleteMessage) {
      const threadId = deleteMessage[1] ?? '';
      const messageId = deleteMessage[2] ?? '';
      if (!threads.has(threadId)) throw new HttpError(404, 'thread_not_found');
      const deleted = await specHost.requireThread(threadId).deleteMessage(messageId);
      if (!deleted) throw new HttpError(404, 'message_not_found');
      sendJson(res, 200, { deleted: true });
      return;
    }
    const fsMatch = path.match(/^\/api\/runtime\/threads\/([^/]+)\/fs\/(.+)$/);
    if (method === 'GET' && fsMatch) {
      const threadId = fsMatch[1] ?? '';
      const filePath = decodeURIComponent(fsMatch[2] ?? '');
      if (filePath.split('/').includes('..')) throw new HttpError(400, 'path_traversal');
      if (!threads.has(threadId)) throw new HttpError(404, 'thread_not_found');
      const data = await specHost.requireThread(threadId).readFile(filePath);
      if (!data) throw new HttpError(404, 'file_not_found');
      const record = await specHost.requireThread(threadId).statFile(filePath);
      res.writeHead(200, {
        'content-type': record?.mimeType ?? 'application/octet-stream',
        'content-length': data.byteLength,
      });
      res.end(Buffer.from(data));
      return;
    }
    const stopMatch = path.match(/^\/api\/runtime\/threads\/([^/]+)\/stop$/);
    if (method === 'POST' && stopMatch) {
      const threadId = stopMatch[1] ?? '';
      if (!threads.has(threadId)) throw new HttpError(404, 'thread_not_found');
      specHost.stop(threadId);
      const status = await specHost.requireThread(threadId).status();
      broadcast(threadId, { type: 'thread_status', status });
      sendJson(res, 200, { status });
      return;
    }
    if (method === 'GET' && !path.startsWith('/api/') && path !== '/healthz' && !path.startsWith('/healthz/')) {
      serveStatic(path, res);
      return;
    }
    throw new HttpError(404, 'not_found');
  }

  function listen(port: number, host = '0.0.0.0'): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        resolve();
      });
    });
  }

  function close(): Promise<void> {
    for (const group of sockets.values()) {
      for (const socket of group) socket.close(1001, 'server_close');
    }
    wss.close();
    return new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }

  return {
    server,
    listen,
    close,
    specHost,
    telemetry,
    token,
    abortRegistry: specHost.transport.abortRegistry,
  };
}

function publicThread(thread: HttpThread): {
  id: string;
  agent_id: string;
  user_id: string | null;
  created_at: number;
  metadata: Record<string, unknown>;
} {
  return {
    id: thread.id,
    agent_id: thread.agentId,
    user_id: thread.userId,
    created_at: thread.createdAt,
    metadata: thread.metadata,
  };
}

function serveStatic(pathname: string, res: ServerResponse): void {
  if (!existsSync(WEB_ROOT)) throw new HttpError(404, 'not_found');
  const requested = pathname === '/' ? '/index.html' : pathname;
  const target = normalize(join(WEB_ROOT, requested));
  if (!target.startsWith(WEB_ROOT)) throw new HttpError(400, 'path_traversal');
  if (!existsSync(target) || !statSync(target).isFile()) throw new HttpError(404, 'not_found');
  const extension = target.split('.').at(-1) ?? '';
  const types: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    svg: 'image/svg+xml',
  };
  res.writeHead(200, { 'content-type': types[extension] ?? 'application/octet-stream' });
  createReadStream(target).pipe(res);
}
