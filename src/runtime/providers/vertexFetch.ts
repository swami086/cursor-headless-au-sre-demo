import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { GoogleAuth } from 'google-auth-library';

import type { VertexEndpointDescriptor, VertexModelDefinitionId } from '../../contracts/index.ts';
import { quotaLimits } from '../telemetryCollector.ts';

export const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
export const MISTRAL_QPM_LIMIT = 45;
export const MISTRAL_TPM_LIMIT = 160_000;
export const QUOTA_WINDOW_MS = 60_000;

const DEFAULT_PROJECT_ID = 'propane-galaxy-498403-n8';

export interface AbortScope {
  readonly runId?: string;
  readonly threadId?: string;
}

export class AbortRegistry {
  private readonly byKey = new Map<string, Set<AbortController>>();

  register(scope: AbortScope, controller = new AbortController()): () => void {
    const keys = scopeKeys(scope);
    for (const key of keys) {
      const set = this.byKey.get(key) ?? new Set<AbortController>();
      set.add(controller);
      this.byKey.set(key, set);
    }
    const unregister = () => {
      for (const key of keys) {
        const set = this.byKey.get(key);
        set?.delete(controller);
        if (set && set.size === 0) this.byKey.delete(key);
      }
    };
    controller.signal.addEventListener('abort', unregister, { once: true });
    return unregister;
  }

  abort(scope: AbortScope): number {
    const controllers = new Set<AbortController>();
    for (const key of scopeKeys(scope)) {
      for (const controller of this.byKey.get(key) ?? []) controllers.add(controller);
    }
    for (const controller of controllers) controller.abort();
    return controllers.size;
  }

  abortAll(): number {
    const controllers = new Set<AbortController>();
    for (const set of this.byKey.values()) {
      for (const controller of set) controllers.add(controller);
    }
    for (const controller of controllers) controller.abort();
    return controllers.size;
  }
}

function scopeKeys(scope: AbortScope): string[] {
  const keys: string[] = [];
  if (scope.runId) keys.push(`run:${scope.runId}`);
  if (scope.threadId) keys.push(`thread:${scope.threadId}`);
  return keys;
}

export interface QuotaLimits {
  readonly qpm: number;
  readonly tpm: number;
}

export class RegionalTokenBucket {
  private readonly hits = new Map<string, Array<{ at: number; tokens: number }>>();

  tryConsume(
    region: string,
    tokens: number,
    limits: QuotaLimits,
    now = Date.now(),
  ): { ok: true } | { ok: false; limit: 'qpm' | 'tpm' } {
    const windowStart = now - QUOTA_WINDOW_MS;
    const rows = (this.hits.get(region) ?? []).filter((row) => row.at > windowStart);
    const usedTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
    if (rows.length >= limits.qpm) {
      this.hits.set(region, rows);
      return { ok: false, limit: 'qpm' };
    }
    if (usedTokens + tokens > limits.tpm) {
      this.hits.set(region, rows);
      return { ok: false, limit: 'tpm' };
    }
    rows.push({ at: now, tokens });
    this.hits.set(region, rows);
    return { ok: true };
  }
}

export interface GoldenTrace {
  readonly id: string;
  readonly model?: string;
  readonly model_definition?: string;
  readonly relationship?: string;
  readonly kind?: string;
  readonly thoughtSignature?: string;
  readonly response: unknown;
}

export interface GoldenTraceFile {
  readonly version: number;
  readonly mode: 'recorded_vertex_replay';
  readonly traces: readonly GoldenTrace[];
}

export interface VertexAttempt {
  readonly region: string;
  readonly status: number;
  readonly url: string;
  readonly source: 'http' | 'bucket' | 'replay';
}

export interface VertexHttpResult {
  readonly mode: 'live' | 'recorded_vertex_replay';
  readonly status: number;
  readonly region: string;
  readonly url: string;
  readonly attempts: readonly VertexAttempt[];
  readonly bodyText: string;
  readonly traceId: string | null;
  readonly response?: Response;
}

export interface AccessTokenProvider {
  getAccessToken(): Promise<string | null | undefined>;
}

export interface VertexCallDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
  readonly auth?: AccessTokenProvider;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly bucket?: RegionalTokenBucket;
  readonly abortRegistry?: AbortRegistry;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly goldenTraces?: GoldenTraceFile;
  readonly projectId?: string;
  readonly estimatedTokens?: number;
  readonly relationship?: string;
}

export interface PostMistralOptions extends VertexCallDeps {
  readonly descriptor: VertexEndpointDescriptor;
  readonly body: object;
  readonly stream: boolean;
  readonly signal?: AbortSignal;
  readonly runId?: string;
  readonly threadId?: string;
}

let googleAuth: GoogleAuth | null = null;

export function getCloudPlatformAuth(): GoogleAuth {
  googleAuth ??= new GoogleAuth({ scopes: [CLOUD_PLATFORM_SCOPE] });
  return googleAuth;
}

export function goldenTracesPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/golden-traces.json');
}

export function loadGoldenTraces(path = goldenTracesPath()): GoldenTraceFile {
  return JSON.parse(readFileSync(path, 'utf8')) as GoldenTraceFile;
}

export function retryJitterMs(random = Math.random): number {
  return 25 + Math.floor(random() * 50);
}

export function mistralPredictUrl(projectId: string, location: string, stream: boolean): string {
  const method = stream ? 'streamRawPredict' : 'rawPredict';
  return `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/mistralai/models/mistral-small-2503:${method}`;
}

export function mistralRegionPlan(
  descriptor: VertexEndpointDescriptor,
): Array<'us-central1' | 'europe-west4'> {
  const primary = descriptor.primaryRegion;
  const fallback = descriptor.fallbackRegion;
  if (primary && fallback && primary !== fallback) return [primary, fallback];
  if (primary) return [primary, primary];
  return ['us-central1', 'europe-west4'];
}

export function selectGoldenTrace(
  traces: GoldenTraceFile,
  modelDefinition: string,
  relationship?: string,
): GoldenTrace {
  if (relationship) {
    const byRelationship = traces.traces.find(
      (trace) => trace.relationship === relationship && trace.model_definition === modelDefinition,
    );
    if (byRelationship) return byRelationship;
  }
  const match = traces.traces.find((trace) => trace.model_definition === modelDefinition);
  const fallback = traces.traces[0];
  if (match) return match;
  if (fallback) return fallback;
  throw new Error('golden traces file has no traces');
}

function projectIdFrom(env: NodeJS.ProcessEnv, explicit?: string): string {
  return explicit
    || env.GOOGLE_CLOUD_PROJECT
    || env.GCLOUD_PROJECT
    || env.GCP_PROJECT
    || DEFAULT_PROJECT_ID;
}

function limitsFor(descriptor: VertexEndpointDescriptor): QuotaLimits {
  if (descriptor.transport === 'streamRawPredict') {
    return quotaLimits(descriptor.id as VertexModelDefinitionId);
  }
  return { qpm: MISTRAL_QPM_LIMIT, tpm: MISTRAL_TPM_LIMIT };
}

function replayResult(
  traces: GoldenTraceFile,
  descriptor: VertexEndpointDescriptor,
  attempts: readonly VertexAttempt[],
  region: string,
  relationship?: string,
): VertexHttpResult {
  const trace = selectGoldenTrace(traces, descriptor.id, relationship);
  const bodyText = JSON.stringify(trace.response);
  return {
    mode: 'recorded_vertex_replay',
    status: 200,
    region,
    url: 'scripts/golden-traces.json',
    attempts: [...attempts, { region, status: 200, url: 'scripts/golden-traces.json', source: 'replay' }],
    bodyText,
    traceId: trace.id,
  };
}

export async function postMistralPredict(options: PostMistralOptions): Promise<VertexHttpResult> {
  const env = options.env ?? process.env;
  const traces = options.goldenTraces ?? loadGoldenTraces();
  const regions = mistralRegionPlan(options.descriptor);
  if (env.MOCK_VERTEX === '1') {
    return replayResult(traces, options.descriptor, [], regions[0] ?? 'recorded', options.relationship);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const auth = options.auth ?? {
    getAccessToken: () => getCloudPlatformAuth().getAccessToken(),
  };
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }));
  const bucket = options.bucket ?? new RegionalTokenBucket();
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const projectId = projectIdFrom(env, options.projectId);
  const limits = limitsFor(options.descriptor);
  const tokens = options.estimatedTokens ?? 1;
  const token = await auth.getAccessToken();
  if (!token) throw new Error('ADC access token unavailable');

  const controller = new AbortController();
  const unregister = options.abortRegistry?.register(
    { runId: options.runId, threadId: options.threadId },
    controller,
  ) ?? (() => {});
  const signals = [controller.signal, options.signal].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];

  const attempts: VertexAttempt[] = [];
  let strikes = 0;
  try {
    for (const region of regions) {
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      const url = mistralPredictUrl(projectId, region, options.stream);
      const slot = bucket.tryConsume(region, tokens, limits, now());
      if (!slot.ok) {
        strikes += 1;
        attempts.push({ region, status: 429, url, source: 'bucket' });
        if (strikes >= 2) {
          return replayResult(traces, options.descriptor, attempts, region, options.relationship);
        }
        await sleep(retryJitterMs(random));
        continue;
      }
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(options.body),
        signal,
      });
      attempts.push({ region, status: response.status, url, source: 'http' });
      if (response.status === 429) {
        strikes += 1;
        if (strikes >= 2) {
          return replayResult(traces, options.descriptor, attempts, region, options.relationship);
        }
        await sleep(retryJitterMs(random));
        continue;
      }
      if (response.status >= 200 && response.status < 300) {
        if (options.stream) {
          return {
            mode: 'live',
            status: response.status,
            region,
            url,
            attempts,
            bodyText: '',
            traceId: null,
            response,
          };
        }
        return {
          mode: 'live',
          status: response.status,
          region,
          url,
          attempts,
          bodyText: await response.text(),
          traceId: null,
        };
      }
      if (response.status >= 500 || response.status === 408) continue;
      return {
        mode: 'live',
        status: response.status,
        region,
        url,
        attempts,
        bodyText: await response.text(),
        traceId: null,
      };
    }
    const last = attempts.at(-1);
    if (strikes >= 2) {
      return replayResult(
        traces,
        options.descriptor,
        attempts,
        last?.region ?? regions[0] ?? 'recorded',
        options.relationship,
      );
    }
    throw new Error(`Vertex Mistral request failed after ${String(attempts.length)} attempts`);
  } finally {
    unregister();
  }
}
