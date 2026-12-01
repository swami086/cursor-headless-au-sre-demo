import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type GenerateContentConfig,
  type GoogleGenAIOptions,
  type Part,
} from '@google/genai';
import type {
  DecisionQuestions,
  DecisionResult,
  ProviderFinishReason,
  ProviderMessage,
  ProviderReasoningDetail,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamChunk,
  ProviderToolCallPart,
  ProviderUsage,
} from '@standardagents/spec';

import type { VertexDecideInput, VertexEndpointDescriptor, VertexGenerateInput } from '../../contracts/providers.ts';
import { tokenBreakdown } from '../telemetryCollector.ts';
import {
  loadGoldenTraces,
  retryJitterMs,
  selectGoldenTrace,
  type AbortRegistry,
  type VertexCallDeps,
} from './vertexFetch.ts';
import { buildDecisionRubricPrompt, parseDecisionRubric } from './structuredRubric.ts';

export const THOUGHT_SIGNATURE_FORMAT = 'google-gemini-v1';
export const GEMINI_LOCATION = 'global' as const;

export function geminiClientOptions(project: string): GoogleGenAIOptions {
  return {
    vertexai: true,
    project,
    location: GEMINI_LOCATION,
  };
}

export function geminiGenerateConfig(input: {
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly json?: boolean;
} = {}): GenerateContentConfig {
  const config: GenerateContentConfig = {
    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
  };
  if (input.temperature !== undefined) config.temperature = input.temperature;
  if (input.signal) config.abortSignal = input.signal;
  if (input.json) config.responseMimeType = 'application/json';
  return config;
}

export function thoughtSignatureFromCall(
  call: ProviderToolCallPart,
  details: readonly ProviderReasoningDetail[] | undefined,
): string | undefined {
  const extra = call.extraContent?.['thoughtSignature'];
  if (typeof extra === 'string' && extra.length > 0) return extra;
  const match = details?.find((detail) => detail.format === THOUGHT_SIGNATURE_FORMAT && typeof detail.data === 'string');
  return match?.data;
}

export function toolCallFromGeminiPart(
  part: Pick<Part, 'thoughtSignature' | 'functionCall'>,
  index: number,
): { toolCall: ProviderToolCallPart; reasoningDetail?: ProviderReasoningDetail } {
  const id = part.functionCall?.id ?? `gemini-call-${String(index)}`;
  const signature = part.thoughtSignature;
  const toolCall: ProviderToolCallPart = {
    id,
    name: part.functionCall?.name ?? 'unknown',
    arguments: part.functionCall?.args ?? {},
  };
  if (!signature) return { toolCall };
  toolCall.extraContent = { thoughtSignature: signature };
  return {
    toolCall,
    reasoningDetail: {
      type: 'encrypted',
      format: THOUGHT_SIGNATURE_FORMAT,
      data: signature,
      id,
    },
  };
}

function textOf(message: ProviderMessage): string {
  if (message.role === 'system') return message.content;
  if (message.role === 'assistant') return message.content ?? '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  if ('text' in content) return content.text;
  return content.error;
}

export function replayThoughtSignature(messages: readonly ProviderMessage[]): Content[] {
  const contents: Content[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: textOf(message) }] });
      continue;
    }
    if (message.role === 'assistant') {
      const parts: Part[] = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        const signature = thoughtSignatureFromCall(call, message.reasoningDetails);
        const part: Part = {
          functionCall: { id: call.id, name: call.name, args: call.arguments },
        };
        if (signature) part.thoughtSignature = signature;
        parts.push(part);
      }
      if (parts.length === 0) parts.push({ text: '' });
      contents.push({ role: 'model', parts });
      continue;
    }
    contents.push({
      role: 'user',
      parts: [{
        functionResponse: {
          id: message.toolCallId,
          name: message.toolName,
          response: { result: textOf(message) },
        },
      }],
    });
  }
  return contents;
}

interface GeminiUsageLike {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
}

interface GeminiResponseLike {
  text?: string;
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: Part[] };
  }>;
  usageMetadata?: GeminiUsageLike;
}

function finishFromGemini(value: string | undefined, hasTools: boolean): ProviderFinishReason {
  if (hasTools) return 'tool_calls';
  if (value === 'MAX_TOKENS') return 'length';
  if (value === 'SAFETY' || value === 'RECITATION') return 'content_filter';
  return 'stop';
}

export function providerResponseFromGemini(response: GeminiResponseLike): ProviderResponse {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  let text = '';
  const toolCalls: ProviderToolCallPart[] = [];
  const reasoningDetails: ProviderReasoningDetail[] = [];
  for (const part of parts) {
    if (part.thought && part.text) {
      reasoningDetails.push({ type: 'text', format: THOUGHT_SIGNATURE_FORMAT, text: part.text });
      continue;
    }
    if (part.functionCall) {
      const captured = toolCallFromGeminiPart(part, toolCalls.length);
      toolCalls.push(captured.toolCall);
      if (captured.reasoningDetail) reasoningDetails.push(captured.reasoningDetail);
      continue;
    }
    if (part.text) text += part.text;
  }
  if (!text && response.text) text = response.text;
  const usageMeta = response.usageMetadata;
  const split = tokenBreakdown({
    promptTokens: usageMeta?.promptTokenCount ?? 0,
    cachedTokens: usageMeta?.cachedContentTokenCount ?? 0,
    completionTokens: usageMeta?.candidatesTokenCount ?? 0,
    reasoningTokens: usageMeta?.thoughtsTokenCount ?? 0,
  });
  const usage: ProviderUsage = {
    promptTokens: split.uncached_input_tokens + split.cached_input_tokens,
    cachedTokens: split.cached_input_tokens,
    completionTokens: split.visible_output_tokens,
    reasoningTokens: split.reasoning_tokens,
    totalTokens: split.total,
    provider: 'google',
  };
  const mapped: ProviderResponse = {
    content: text || null,
    finishReason: finishFromGemini(response.candidates?.[0]?.finishReason, toolCalls.length > 0),
    usage,
    metadata: { logprobs_available: false },
  };
  if (toolCalls.length > 0) mapped.toolCalls = toolCalls;
  if (reasoningDetails.length > 0) mapped.reasoningDetails = reasoningDetails;
  return mapped;
}

function projectId(deps: VertexCallDeps): string {
  const env = deps.env ?? process.env;
  return deps.projectId
    || env.GOOGLE_CLOUD_PROJECT
    || env.GCLOUD_PROJECT
    || 'propane-galaxy-498403-n8';
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record['status'] === 'number') return record['status'];
  if (typeof record['statusCode'] === 'number') return record['statusCode'];
  return undefined;
}

function replayGemini(descriptor: VertexEndpointDescriptor, deps: VertexCallDeps): ProviderResponse {
  const traces = deps.goldenTraces ?? loadGoldenTraces();
  const trace = selectGoldenTrace(traces, descriptor.id, deps.relationship);
  const response = providerResponseFromGemini((trace.response ?? {}) as GeminiResponseLike);
  return {
    ...response,
    metadata: { ...response.metadata, mode: 'recorded_vertex_replay', traceId: trace.id },
  };
}

export interface GeminiModels {
  generateContent(params: {
    model: string;
    contents: Content[];
    config?: GenerateContentConfig;
  }): Promise<GeminiResponseLike>;
  generateContentStream?(params: {
    model: string;
    contents: Content[];
    config?: GenerateContentConfig;
  }): Promise<AsyncIterable<GeminiResponseLike>>;
}

let sharedClient: GoogleGenAI | null = null;

function defaultClient(deps: VertexCallDeps): GeminiModels {
  sharedClient ??= new GoogleGenAI(geminiClientOptions(projectId(deps)));
  return sharedClient.models as GeminiModels;
}

async function withAbort<T>(
  deps: VertexCallDeps,
  request: ProviderRequest,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const registry: AbortRegistry | undefined = deps.abortRegistry;
  const controller = new AbortController();
  const unregister = registry?.register({
    runId: typeof request.providerOptions?.['runId'] === 'string' ? request.providerOptions['runId'] : undefined,
    threadId: typeof request.providerOptions?.['threadId'] === 'string' ? request.providerOptions['threadId'] : request.user,
  }, controller) ?? (() => {});
  const signals = [controller.signal, request.signal].filter((signal): signal is AbortSignal => Boolean(signal));
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  try {
    return await run(signal);
  } finally {
    unregister();
  }
}

export async function geminiGenerate(
  input: VertexGenerateInput,
  deps: VertexCallDeps & { client?: GeminiModels } = {},
): Promise<ProviderResponse> {
  const env = deps.env ?? process.env;
  if (env.MOCK_VERTEX === '1') {
    const relationship = typeof input.request.providerOptions?.['relationship'] === 'string'
      ? input.request.providerOptions['relationship']
      : deps.relationship;
    return replayGemini(input.descriptor, { ...deps, relationship });
  }
  const client = deps.client ?? defaultClient(deps);
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }));
  return withAbort(deps, input.request, async (signal) => {
    const params = {
      model: input.descriptor.vertexModel,
      contents: replayThoughtSignature(input.request.messages),
      config: geminiGenerateConfig({
        temperature: input.request.temperature,
        signal,
        json: input.request.responseFormat?.type === 'json',
      }),
    };
    let strikes = 0;
    for (;;) {
      try {
        const response = await client.generateContent(params);
        return providerResponseFromGemini(response);
      } catch (error) {
        if (statusOf(error) !== 429) throw error;
        strikes += 1;
        if (strikes >= 2) return replayGemini(input.descriptor, deps);
        await sleep(retryJitterMs(deps.random));
      }
    }
  });
}

export async function geminiStream(
  input: VertexGenerateInput,
  deps: VertexCallDeps & { client?: GeminiModels } = {},
): Promise<AsyncIterable<ProviderStreamChunk>> {
  const response = await geminiGenerate(input, deps);
  return (async function* chunks() {
    if (response.content) {
      yield { type: 'content-delta' as const, delta: response.content };
      yield { type: 'content-done' as const };
    }
    for (const call of response.toolCalls ?? []) {
      yield { type: 'tool-call-start' as const, id: call.id, name: call.name, extraContent: call.extraContent };
      yield { type: 'tool-call-done' as const, id: call.id, arguments: call.arguments, extraContent: call.extraContent };
    }
    yield {
      type: 'finish' as const,
      finishReason: response.finishReason,
      usage: response.usage,
      reasoningDetails: response.reasoningDetails,
    };
  })();
}

export async function geminiDecide<const Q extends DecisionQuestions>(
  input: VertexDecideInput<Q>,
  deps: VertexCallDeps & { client?: GeminiModels } = {},
): Promise<DecisionResult<Q>> {
  const generated = await geminiGenerate({
    descriptor: input.descriptor,
    config: input.config,
    request: {
      model: input.descriptor.vertexModel,
      temperature: 0,
      responseFormat: { type: 'json' },
      signal: input.request.signal,
      messages: [
        { role: 'system', content: 'Reply with the JSON rubric only.' },
        { role: 'user', content: buildDecisionRubricPrompt(input.request) },
      ],
    },
  }, deps);
  return parseDecisionRubric(
    generated.content ?? '',
    input.request,
    input.descriptor.vertexModel,
    generated.usage,
  );
}
