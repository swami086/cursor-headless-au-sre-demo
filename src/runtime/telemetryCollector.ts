import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TelemetrySinkPort } from '../contracts/ports.ts';
import {
  LlmTelemetryTickSchema,
  type ExecutionMode,
  type LlmCallKind,
  type LlmTelemetryTick,
  type TelemetryLlmCallEvent,
  type VertexModelDefinitionId,
} from '../contracts/schemas.ts';

export const COST_CEILING_CALLS = 14;
export const COST_CEILING_TOKENS = 55_000;
export const DEFAULT_ALERTS_PER_DAY = 2_000;

export interface VertexPriceRow {
  readonly model: string;
  readonly inputPricePer1MUsd: number;
  readonly cachedInputPricePer1MUsd: number | null;
  readonly outputPricePer1MUsd: number;
  readonly reasoningPricePer1MUsd: number;
  readonly qpmLimit: number;
  readonly tpmLimit: number;
  readonly location: string;
}

export interface VertexPricingCatalog {
  readonly asOf: string;
  readonly models: Readonly<Record<string, VertexPriceRow>>;
}

export interface TokenBreakdownInput {
  readonly promptTokens: number;
  readonly cachedTokens?: number;
  readonly completionTokens: number;
  readonly reasoningTokens?: number;
}

export interface TokenBreakdown {
  readonly uncached_input_tokens: number;
  readonly cached_input_tokens: number;
  readonly visible_output_tokens: number;
  readonly reasoning_tokens: number;
  readonly total: number;
}

export interface LlmCallInput {
  readonly run_id: string;
  readonly thread_id: string;
  readonly execution_mode: ExecutionMode;
  readonly model: string;
  readonly model_definition: VertexModelDefinitionId;
  readonly call_kind: LlmCallKind;
  readonly uncached_input_tokens: number;
  readonly cached_input_tokens: number;
  readonly visible_output_tokens: number;
  readonly reasoning_tokens: number;
  readonly region: string;
  readonly ttft_ms?: number;
  readonly total_llm_ms?: number;
  readonly malformed_tool_calls?: number;
  readonly out_of_scope_tool_attempts?: number;
  readonly step_cap_hits?: number;
  readonly http_429_retries?: number;
  readonly probability_source?: 'structured_rubric';
  readonly logprobs_available?: false;
}

export interface RecordResult {
  readonly tick: LlmTelemetryTick;
  readonly ceiling: 'ok' | 'COST_CEILING_BREACHED';
  readonly calls: number;
  readonly total_tokens: number;
}

interface RunRollup {
  calls: number;
  totalTokens: number;
  costUsd: number;
  malformedToolCalls: number;
  outOfScopeToolAttempts: number;
  stepCapHits: number;
  http429Retries: number;
  seq: number;
  ceiling: 'ok' | 'COST_CEILING_BREACHED';
}

let cachedCatalog: VertexPricingCatalog | null = null;

export function vertexPricingPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../../config/vertex-pricing.json');
}

export function loadVertexPricing(path = vertexPricingPath()): VertexPricingCatalog {
  if (cachedCatalog && path === vertexPricingPath()) return cachedCatalog;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    asOf: string;
    models: Record<string, VertexPriceRow>;
  };
  const catalog: VertexPricingCatalog = { asOf: parsed.asOf, models: parsed.models };
  if (path === vertexPricingPath()) cachedCatalog = catalog;
  return catalog;
}

export function priceTokenUsage(input: {
  readonly model_definition: VertexModelDefinitionId;
  readonly uncached_input_tokens: number;
  readonly cached_input_tokens: number;
  readonly visible_output_tokens: number;
  readonly reasoning_tokens: number;
}, catalog = loadVertexPricing()): number {
  const row = catalog.models[input.model_definition];
  if (!row) {
    throw new Error(`vertex pricing missing model ${input.model_definition}`);
  }
  const perMillion = (tokens: number, rate: number) => (tokens * rate) / 1_000_000;
  const cachedRate = row.cachedInputPricePer1MUsd ?? 0;
  return perMillion(input.uncached_input_tokens, row.inputPricePer1MUsd)
    + perMillion(input.cached_input_tokens, cachedRate)
    + perMillion(input.visible_output_tokens, row.outputPricePer1MUsd)
    + perMillion(input.reasoning_tokens, row.reasoningPricePer1MUsd);
}

export function quotaLimits(
  modelDefinition: VertexModelDefinitionId,
  catalog = loadVertexPricing(),
): { qpm: number; tpm: number } {
  const row = catalog.models[modelDefinition];
  if (!row) throw new Error(`vertex pricing missing model ${modelDefinition}`);
  return { qpm: row.qpmLimit, tpm: row.tpmLimit };
}

export function tokenBreakdown(input: TokenBreakdownInput): TokenBreakdown {
  const cached = Math.max(0, input.cachedTokens ?? 0);
  const uncached = Math.max(0, input.promptTokens - cached);
  const visible = Math.max(0, input.completionTokens);
  const reasoning = Math.max(0, input.reasoningTokens ?? 0);
  return {
    uncached_input_tokens: uncached,
    cached_input_tokens: cached,
    visible_output_tokens: visible,
    reasoning_tokens: reasoning,
    total: uncached + cached + visible + reasoning,
  };
}

export function annualizedUsd(runCostUsd: number, alertsPerDay = DEFAULT_ALERTS_PER_DAY): number {
  return runCostUsd * alertsPerDay * 365;
}

function totalTokens(input: LlmCallInput): number {
  return input.uncached_input_tokens
    + input.cached_input_tokens
    + input.visible_output_tokens
    + input.reasoning_tokens;
}

export class TelemetryCollector {
  private readonly runs = new Map<string, RunRollup>();
  private readonly sink: TelemetrySinkPort | undefined;
  private readonly now: () => Date;
  private onEvent: ((event: TelemetryLlmCallEvent) => void | Promise<void>) | undefined;

  constructor(sink?: TelemetrySinkPort, now: () => Date = () => new Date()) {
    this.sink = sink;
    this.now = now;
  }

  /** Live UI/WS fan-out for incident stream events produced by this collector. */
  setOnEvent(handler: ((event: TelemetryLlmCallEvent) => void | Promise<void>) | undefined): void {
    this.onEvent = handler;
  }

  getRun(runId: string): RunRollup | undefined {
    return this.runs.get(runId);
  }

  ceilingFor(calls: number, tokens: number): 'ok' | 'COST_CEILING_BREACHED' {
    if (calls > COST_CEILING_CALLS || tokens > COST_CEILING_TOKENS) return 'COST_CEILING_BREACHED';
    return 'ok';
  }

  noteQuality(runId: string, counts: {
    malformed_tool_calls?: number;
    out_of_scope_tool_attempts?: number;
    step_cap_hits?: number;
    http_429_retries?: number;
  }): void {
    const rollup = this.rollup(runId);
    rollup.malformedToolCalls += counts.malformed_tool_calls ?? 0;
    rollup.outOfScopeToolAttempts += counts.out_of_scope_tool_attempts ?? 0;
    rollup.stepCapHits += counts.step_cap_hits ?? 0;
    rollup.http429Retries += counts.http_429_retries ?? 0;
  }

  private rollup(runId: string): RunRollup {
    const existing = this.runs.get(runId);
    if (existing) return existing;
    const created: RunRollup = {
      calls: 0,
      totalTokens: 0,
      costUsd: 0,
      malformedToolCalls: 0,
      outOfScopeToolAttempts: 0,
      stepCapHits: 0,
      http429Retries: 0,
      seq: 0,
      ceiling: 'ok',
    };
    this.runs.set(runId, created);
    return created;
  }

  async record(input: LlmCallInput): Promise<RecordResult> {
    const cost = priceTokenUsage(input);
    const tick = LlmTelemetryTickSchema.parse({
      ...input,
      ttft_ms: input.ttft_ms ?? 0,
      total_llm_ms: input.total_llm_ms ?? 0,
      cost_usd: cost,
      malformed_tool_calls: input.malformed_tool_calls ?? 0,
      out_of_scope_tool_attempts: input.out_of_scope_tool_attempts ?? 0,
      step_cap_hits: input.step_cap_hits ?? 0,
      http_429_retries: input.http_429_retries ?? 0,
    });
    return this.ingestTick(tick);
  }

  async ingestTick(tick: LlmTelemetryTick): Promise<RecordResult> {
    const parsed = LlmTelemetryTickSchema.parse(tick);
    const rollup = this.rollup(parsed.run_id);
    rollup.calls += 1;
    rollup.totalTokens += totalTokens(parsed);
    rollup.costUsd += parsed.cost_usd;
    rollup.malformedToolCalls += parsed.malformed_tool_calls;
    rollup.outOfScopeToolAttempts += parsed.out_of_scope_tool_attempts;
    rollup.stepCapHits += parsed.step_cap_hits;
    rollup.http429Retries += parsed.http_429_retries;
    rollup.seq += 1;
    rollup.ceiling = this.ceilingFor(rollup.calls, rollup.totalTokens);
    this.runs.set(parsed.run_id, rollup);

    const event: TelemetryLlmCallEvent = {
      event: 'telemetry_llm_call',
      run_id: parsed.run_id,
      at: this.now().toISOString(),
      seq: rollup.seq,
      tick: parsed,
    };
    // When a live onEvent fan-out is attached (HTTP/WS), it owns persistence +
    // remaps seq onto the incident stream counter. Sink directly only in tests.
    if (this.onEvent) await this.onEvent(event);
    else if (this.sink) await this.sink.emitIncidentEvent(event);

    return {
      tick: parsed,
      ceiling: rollup.ceiling,
      calls: rollup.calls,
      total_tokens: rollup.totalTokens,
    };
  }
}
