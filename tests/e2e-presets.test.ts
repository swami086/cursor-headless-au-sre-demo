import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import WebSocket from 'ws';

import type {
  GraphQueryEnvelope,
  ReadOnlyContextGraphPort,
} from '../src/contracts/ports.ts';
import type { SreStreamEvent } from '../src/contracts/index.ts';
import { createControlPlane, openRuntimeStateStore } from '../src/control-plane/index.ts';
import { createHttpWsServer } from '../src/runtime/httpWsServer.ts';
import { createVertexTransport } from '../src/runtime/providers/vertexTransport.ts';
import { SpecHost } from '../src/runtime/specHost.ts';
import { TelemetryCollector } from '../src/runtime/telemetryCollector.ts';

const SNAPSHOT = 'a1'.repeat(32);
const BEARER = 'e2e-demo-token';
const PRESETS = ['preset_a', 'preset_b', 'preset_c'] as const;
const MODES = ['small', 'hybrid', 'frontier'] as const;

function envelope<T>(data: T, rowCount: number): GraphQueryEnvelope<T> {
  return { data, truncated: false, graph_query_ms: 1, row_count: rowCount };
}

function fixtureGraph(snapshot: string): ReadOnlyContextGraphPort {
  return {
    query_otel_error_spans() {
      return Promise.reject(new Error('unused'));
    },
    query_service_metrics_and_k8s() {
      return Promise.resolve(envelope({
        metrics: [],
        workload: { node_id: 'svc:checkout-service', replicas: 3, deployment_sha: 'sha_418' },
      }, 1));
    },
    query_recent_deployments_and_prs() {
      return Promise.resolve(envelope({ deployments: [], pull_requests: [] }, 0));
    },
    query_ci_pipeline_run() {
      return Promise.reject(new Error('unused'));
    },
    diff_orbit_symbol_across_commits(args) {
      return Promise.resolve(envelope({
        symbol_fqn: args.symbol_fqn,
        file_path: args.file_path,
        from_commit: 'sha_417',
        to_commit: 'sha_418',
        from_excerpt: 'export const MAX_POOL_SIZE = 40;',
        to_excerpt: 'export const MAX_POOL_SIZE = 80;',
      }, 1));
    },
    query_service_constraints_and_jira() {
      return Promise.resolve(envelope({
        constraints: [{ node_id: 'dbproxy:pgbouncer', max_client_conn: 200, reserved_other_services: 40 }],
        issues: [{ node_id: 'jira:PLAT-1092', title: 'ceiling', status: 'Open' }],
      }, 2));
    },
    read_operational_runbook() {
      return Promise.reject(new Error('unused'));
    },
    getSnapshotMetadata() {
      return Promise.resolve({
        context_snapshot_hash: snapshot,
        commit_shas: ['sha_417', 'sha_418'],
        captured_at: '2026-11-11T00:00:00.000Z',
      });
    },
  };
}

function stageEvent(
  runId: string,
  seq: number,
  to_phase: 'STAGE_2_INVESTIGATING' | 'AWAITING_HUMAN',
): SreStreamEvent {
  return {
    event: 'stage_changed',
    run_id: runId,
    at: new Date().toISOString(),
    seq,
    from_phase: null,
    to_phase,
  };
}

function telemetryEvent(runId: string, mode: (typeof MODES)[number], seq: number): SreStreamEvent {
  return {
    event: 'telemetry_llm_call',
    run_id: runId,
    at: new Date().toISOString(),
    seq,
    tick: {
      run_id: runId,
      thread_id: 'thread-fixture',
      execution_mode: mode,
      model: 'mistral-small-2503',
      model_definition: mode === 'hybrid' ? 'vertex_mistral_small_eu' : 'vertex_mistral_small_us',
      call_kind: 'specialist_step',
      uncached_input_tokens: 1200,
      cached_input_tokens: 400,
      visible_output_tokens: 90,
      reasoning_tokens: mode === 'frontier' ? 220 : 0,
      ttft_ms: 40,
      total_llm_ms: 180 + seq * 10,
      cost_usd: mode === 'frontier' ? 0.08 : mode === 'hybrid' ? 0.02 : 0.004,
      malformed_tool_calls: 0,
      out_of_scope_tool_attempts: 0,
      step_cap_hits: 0,
      http_429_retries: 0,
      region: 'us-central1',
    },
  };
}

async function jsonFetch<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, init);
  const body = await res.json();
  if (!res.ok) throw new Error(`${path} ${String(res.status)}: ${JSON.stringify(body)}`);
  return body as T;
}

let baseUrl = '';
let http: ReturnType<typeof createHttpWsServer>;
let tmpDir = '';
let stateStore: Awaited<ReturnType<typeof openRuntimeStateStore>>;

before(async () => {
  process.env.MOCK_VERTEX = '1';
  tmpDir = mkdtempSync(join(tmpdir(), 'sre-e2e-'));
  stateStore = await openRuntimeStateStore({
    driver: 'sqlite',
    sqlitePath: join(tmpDir, 'runtime.sqlite'),
  });
  const graph = fixtureGraph(SNAPSHOT);
  const transport = createVertexTransport({ env: process.env });
  const telemetry = new TelemetryCollector();
  const specHost = new SpecHost({ transport, telemetry, env: process.env });
  http = createHttpWsServer({
    graph,
    controlPlane: createControlPlane({ graph, store: stateStore }),
    telemetryCollector: telemetry,
    specHost,
    env: process.env,
    token: BEARER,
  });
  await http.listen(0, '127.0.0.1');
  const addr = http.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${String(port)}`;
});

after(async () => {
  await http.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('e2e presets webhook matrix', () => {
  for (const preset of PRESETS) {
    for (const mode of MODES) {
      test(`${preset} · ${mode}`, async () => {
        const cfg = await jsonFetch<{ cluster_mutations: number }>(baseUrl, '/api/demo/config');
        assert.equal(cfg.cluster_mutations, 0);

        const webhook = await jsonFetch<{ runs: Array<{ run_id: string; mode: string }> }>(
          baseUrl,
          '/api/webhooks/incidents',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${BEARER}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              idempotencyKey: `e2e-${preset}-${mode}-${Date.now()}`,
              presetId: preset,
              policyPack: 'v1-level2-default',
              modes: [mode],
            }),
          },
        );
        assert.equal(webhook.runs.length, 1);
        const runId = webhook.runs[0]?.run_id;
        assert.ok(runId);

        await jsonFetch(baseUrl, `/api/incidents/${runId}/events`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(stageEvent(runId, 0, 'STAGE_2_INVESTIGATING')),
        });
        await jsonFetch(baseUrl, `/api/incidents/${runId}/events`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(telemetryEvent(runId, mode, 1)),
        });

        const eventLog = await jsonFetch<{ events: SreStreamEvent[] }>(baseUrl, `/api/incidents/${runId}/events`, {
          headers: { Authorization: `Bearer ${BEARER}` },
        });
        assert.equal(eventLog.events.length, 2);
        assert.equal(eventLog.events[0]?.seq, 0);
        assert.equal(eventLog.events[1]?.seq, 1);

        const thread = await jsonFetch<{ id: string }>(baseUrl, '/api/runtime/threads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agent_id: `sre_loop_${mode}`,
            run_id: runId,
            execution_mode: mode,
          }),
        });

        await jsonFetch(baseUrl, `/api/runtime/threads/${thread.id}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'e2e hydration seed' }),
        });

        const ticket = await jsonFetch<{ ticket: string }>(baseUrl, '/api/runtime/auth/websocket-ticket', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ threadId: thread.id }),
        });

        const origin = new URL(baseUrl);
        const ws = new WebSocket(
          `ws://${origin.hostname}:${origin.port}/api/runtime/threads/${thread.id}/stream?ticket=${ticket.ticket}&depth=2&includeSilent=true`,
        );
        const frames: string[] = [];
        const wsHydrated = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error(`ws timeout (${String(frames.length)} frames)`));
          }, 5000);
          const maybeDone = () => {
            const hasStatus = frames.some((f) => f.includes('"type":"thread_status"'));
            const hasMessage = frames.some((f) => f.includes('"type":"message_data"'));
            if (hasStatus && hasMessage) {
              clearTimeout(timer);
              resolve();
            }
          };
          ws.on('message', (data) => {
            frames.push(String(data));
            maybeDone();
          });
          ws.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        await wsHydrated;
        const statusIdx = frames.findIndex((f) => f.includes('"type":"thread_status"'));
        const messageIdx = frames.findIndex((f) => f.includes('"type":"message_data"'));
        assert.ok(statusIdx >= 0);
        assert.ok(messageIdx >= 0);
        assert.ok(statusIdx < messageIdx);

        await jsonFetch(baseUrl, '/api/control-plane/red-button', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'trip', actor: 'e2e', reason: 'mid-flight', run_id: runId }),
        });
        const tripped = await jsonFetch<{ status: string }>(baseUrl, '/api/control-plane/red-button');
        assert.equal(tripped.status, 'TRIPPED');

        await jsonFetch(baseUrl, '/api/control-plane/red-button', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'reset', actor: 'e2e', reason: 'post-park', run_id: null }),
        });

        await jsonFetch(baseUrl, `/api/incidents/${runId}/events`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(stageEvent(runId, 2, 'AWAITING_HUMAN')),
        });

        await jsonFetch(baseUrl, '/api/control-plane/red-button', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'trip', actor: 'e2e', reason: 'post-park', run_id: runId }),
        });
        const staleGen = (await jsonFetch<{ red_button_generation: number }>(
          baseUrl,
          '/api/control-plane/red-button',
        )).red_button_generation;
        const blocked = await jsonFetch<{ outcome: string }>(baseUrl, '/api/control-plane/actuate', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            run_id: runId,
            proposal_hash: 'b'.repeat(64),
            expected_red_button_generation: staleGen - 1,
            context_snapshot_hash: SNAPSHOT,
          }),
        });
        assert.equal(blocked.outcome, 'STOPPED_KILL_SWITCH');

        await jsonFetch(baseUrl, '/api/control-plane/red-button', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'reset', actor: 'e2e', reason: 'arm-again', run_id: null }),
        });
        const armed = await jsonFetch<{ red_button_generation: number; status: string }>(
          baseUrl,
          '/api/control-plane/red-button',
        );
        assert.equal(armed.status, 'ARMED');
        const proposalHash = 'b'.repeat(64);
        await stateStore.bindRunProposal({
          run_id: runId,
          proposal_hash: proposalHash,
          context_snapshot_hash: SNAPSHOT,
        });
        const actuation = await jsonFetch<{ outcome: string }>(baseUrl, '/api/control-plane/actuate', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${BEARER}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            run_id: runId,
            proposal_hash: proposalHash,
            expected_red_button_generation: armed.red_button_generation,
            context_snapshot_hash: SNAPSHOT,
          }),
        });
        assert.equal(actuation.outcome, 'clean');

        const cfgAfter = await jsonFetch<{ cluster_mutations: number }>(baseUrl, '/api/demo/config');
        assert.equal(cfgAfter.cluster_mutations, 0);

        ws.close();
      });
    }
  }
});

test('static web bundle is served when dist/web exists', async () => {
  const res = await fetch(`${baseUrl}/`);
  if (res.status === 404) {
    return;
  }
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /CTO Console|Governed SRE Agent/);
});
