import { createHash } from 'node:crypto';

import type {
  DecisionQuestions,
  DecisionResult,
  ProviderFinishReason,
  ProviderMessage,
  ProviderMessageContent,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamChunk,
  ProviderTool,
  ProviderToolCallPart,
  ProviderToolResultContent,
  ProviderUsage,
} from '@standardagents/spec';

import type { VertexDecideInput, VertexGenerateInput } from '../../contracts/providers.ts';
import { postMistralPredict, type VertexCallDeps } from './vertexFetch.ts';
import { buildDecisionRubricPrompt, parseDecisionRubric } from './structuredRubric.ts';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export interface MistralToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface MistralWireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: MistralToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface MistralRequestBody {
  model: string;
  messages: MistralWireMessage[];
  temperature: number;
  tools?: Array<{
    type: 'function';
    function: {
      name: string;
      description: string;
      parameters?: Record<string, unknown>;
    };
  }>;
}

export class ToolCallIdCodec {
  private readonly uuidToShort = new Map<string, string>();
  private readonly shortToUuid = new Map<string, string>();

  encode(uuid: string): string {
    const existing = this.uuidToShort.get(uuid);
    if (existing) return existing;
    let salt = 0;
    let short = hashUuidToBase62(uuid, salt);
    while (this.shortToUuid.has(short) && this.shortToUuid.get(short) !== uuid) {
      salt += 1;
      short = hashUuidToBase62(uuid, salt);
    }
    this.uuidToShort.set(uuid, short);
    this.shortToUuid.set(short, uuid);
    return short;
  }

  decode(short: string): string {
    const uuid = this.shortToUuid.get(short);
    if (!uuid) throw new Error(`unknown toolCallId ${short}`);
    return uuid;
  }

  has(short: string): boolean {
    return this.shortToUuid.has(short);
  }
}

export function createToolCallIdCodec(): ToolCallIdCodec {
  return new ToolCallIdCodec();
}

export function hashUuidToBase62(uuid: string, salt = 0): string {
  const material = salt === 0 ? `toolCallId:${uuid}` : `toolCallId:${uuid}:${String(salt)}`;
  const digest = createHash('sha256').update(material).digest();
  let n = 0n;
  for (const byte of digest.subarray(0, 16)) n = (n << 8n) + BigInt(byte);
  const chars: string[] = [];
  for (let index = 0; index < 9; index += 1) {
    chars.push(BASE62[Number(n % 62n)] ?? '0');
    n /= 62n;
  }
  return chars.join('');
}

export function stripAtVersion(model: string): string {
  const at = model.lastIndexOf('@');
  if (at <= 0) return model;
  return model.slice(0, at);
}

export function coalesceConsecutiveRoles<T extends {
  role: string;
  content?: string | null;
  tool_calls?: readonly unknown[];
}>(messages: readonly T[]): T[] {
  const out: T[] = [];
  for (const message of messages) {
    const last = out.at(-1);
    const mergeable = last !== undefined
      && last.role === message.role
      && (message.role === 'system' || message.role === 'user' || message.role === 'assistant')
      && (last.tool_calls?.length ?? 0) === 0
      && (message.tool_calls?.length ?? 0) === 0;
    if (mergeable && last) {
      const left = last.content ?? '';
      const right = message.content ?? '';
      const content = left && right ? `${left}\n${right}` : left || right;
      out[out.length - 1] = { ...last, content: content || null };
      continue;
    }
    out.push({ ...message });
  }
  return out;
}

function partsToString(content: ProviderMessageContent | ProviderToolResultContent): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (part.type === 'text' ? part.text : '')).filter(Boolean).join('\n');
  }
  if ('text' in content) return content.text;
  return content.error;
}

function textContent(message: ProviderMessage): string {
  if (message.role === 'system') return message.content;
  if (message.role === 'assistant') return message.content ?? '';
  return partsToString(message.content);
}

function toMistralMessage(message: ProviderMessage, codec: ToolCallIdCodec): MistralWireMessage {
  if (message.role === 'tool') {
    return {
      role: 'tool',
      content: textContent(message),
      tool_call_id: codec.encode(message.toolCallId),
      name: message.toolName,
    };
  }
  if (message.role === 'assistant') {
    const toolCalls = (message.toolCalls ?? []).map((call) => ({
      id: codec.encode(call.id),
      type: 'function' as const,
      function: {
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      },
    }));
    const wire: MistralWireMessage = {
      role: 'assistant',
      content: message.content ?? null,
    };
    if (toolCalls.length > 0) wire.tool_calls = toolCalls;
    return wire;
  }
  return {
    role: message.role,
    content: textContent(message),
  };
}

export function buildMistralRequestBody(input: {
  readonly model: string;
  readonly messages: readonly ProviderMessage[];
  readonly codec: ToolCallIdCodec;
  readonly tools?: readonly ProviderTool[];
  readonly temperature?: number;
}): MistralRequestBody {
  const mapped = input.messages.map((message) => toMistralMessage(message, input.codec));
  const body: MistralRequestBody = {
    model: stripAtVersion(input.model),
    messages: coalesceConsecutiveRoles(mapped),
    temperature: input.temperature ?? 0,
  };
  if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      },
    }));
  }
  return body;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function numberField(record: Record<string, unknown> | null, key: string): number {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function finishReason(value: unknown): ProviderFinishReason {
  if (value === 'stop' || value === 'length' || value === 'tool_calls' || value === 'content_filter' || value === 'error') {
    return value;
  }
  if (value === 'tool_calls' || value === 'tool_use') return 'tool_calls';
  return 'stop';
}

function restoreId(codec: ToolCallIdCodec, short: string): string {
  return codec.has(short) ? codec.decode(short) : short;
}

export function mapMistralToolCalls(
  calls: readonly MistralToolCall[],
  codec: ToolCallIdCodec,
): { toolCalls: ProviderToolCallPart[]; malformed: number } {
  const toolCalls: ProviderToolCallPart[] = [];
  let malformed = 0;
  for (const call of calls) {
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(call.function.arguments || '{}');
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      } else {
        malformed += 1;
      }
    } catch {
      malformed += 1;
    }
    toolCalls.push({
      id: restoreId(codec, call.id),
      name: call.function.name,
      arguments: args,
    });
  }
  return { toolCalls, malformed };
}

export function providerResponseFromMistral(json: unknown, codec: ToolCallIdCodec): ProviderResponse {
  const root = asRecord(json);
  const choice = asRecord((root?.['choices'] as unknown[] | undefined)?.[0]);
  const message = asRecord(choice?.['message']) ?? asRecord(choice?.['delta']);
  const rawCalls = Array.isArray(message?.['tool_calls']) ? message['tool_calls'] as MistralToolCall[] : [];
  const mapped = mapMistralToolCalls(rawCalls, codec);
  const usageRecord = asRecord(root?.['usage']);
  const promptTokens = numberField(usageRecord, 'prompt_tokens');
  const completionTokens = numberField(usageRecord, 'completion_tokens');
  const usage: ProviderUsage = {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    provider: 'mistralai',
  };
  const content = typeof message?.['content'] === 'string' ? message['content'] : null;
  const response: ProviderResponse = {
    content,
    finishReason: mapped.toolCalls.length > 0 && choice?.['finish_reason'] == null
      ? 'tool_calls'
      : finishReason(choice?.['finish_reason']),
    usage,
    metadata: { malformed_tool_calls: mapped.malformed },
  };
  if (mapped.toolCalls.length > 0) response.toolCalls = mapped.toolCalls;
  return response;
}

interface SseTool {
  id: string;
  name: string;
  arguments: string;
}

export function parseMistralSse(text: string, codec: ToolCallIdCodec): ProviderStreamChunk[] {
  const chunks: ProviderStreamChunk[] = [];
  const tools = new Map<number, SseTool>();
  let finish: ProviderFinishReason = 'stop';
  let usage: ProviderUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, provider: 'mistralai' };
  let malformed = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      malformed += 1;
      continue;
    }
    const root = asRecord(parsed);
    const choice = asRecord((root?.['choices'] as unknown[] | undefined)?.[0]);
    const delta = asRecord(choice?.['delta']) ?? asRecord(choice?.['message']);
    if (typeof delta?.['content'] === 'string' && delta['content']) {
      chunks.push({ type: 'content-delta', delta: delta['content'] });
    }
    if (Array.isArray(delta?.['tool_calls'])) {
      for (const raw of delta['tool_calls'] as unknown[]) {
        const call = asRecord(raw);
        if (!call) continue;
        const index = typeof call['index'] === 'number' ? call['index'] : 0;
        const current = tools.get(index) ?? { id: '', name: '', arguments: '' };
        if (typeof call['id'] === 'string') current.id = call['id'];
        const fn = asRecord(call['function']);
        if (typeof fn?.['name'] === 'string') current.name = fn['name'];
        if (typeof fn?.['arguments'] === 'string') current.arguments += fn['arguments'];
        tools.set(index, current);
      }
    }
    if (choice?.['finish_reason'] != null) finish = finishReason(choice['finish_reason']);
    const usageRecord = asRecord(root?.['usage']);
    if (usageRecord) {
      const promptTokens = numberField(usageRecord, 'prompt_tokens');
      const completionTokens = numberField(usageRecord, 'completion_tokens');
      usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, provider: 'mistralai' };
    }
  }
  if (chunks.some((chunk) => chunk.type === 'content-delta')) chunks.push({ type: 'content-done' });
  for (const tool of tools.values()) {
    const id = restoreId(codec, tool.id);
    chunks.push({ type: 'tool-call-start', id, name: tool.name });
    if (tool.arguments) chunks.push({ type: 'tool-call-delta', id, argumentsDelta: tool.arguments });
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(tool.arguments || '{}');
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      else malformed += 1;
    } catch {
      malformed += 1;
    }
    chunks.push({ type: 'tool-call-done', id, arguments: args });
  }
  chunks.push({
    type: 'finish',
    finishReason: tools.size > 0 && finish === 'stop' ? 'tool_calls' : finish,
    usage: { ...usage, ...(malformed > 0 ? {} : {}) },
  });
  if (malformed > 0) {
    chunks.push({ type: 'error', error: `${String(malformed)} malformed tool arguments`, code: 'malformed_tool_calls' });
  }
  return chunks;
}

function scopeFrom(request: ProviderRequest): {
  runId?: string;
  threadId?: string;
  relationship?: string;
} {
  const options = request.providerOptions;
  const runId = typeof options?.['runId'] === 'string' ? options['runId'] : undefined;
  const threadId = typeof options?.['threadId'] === 'string' ? options['threadId'] : request.user;
  const relationship = typeof options?.['relationship'] === 'string' ? options['relationship'] : undefined;
  return { runId, threadId, relationship };
}

function emptyUsage(): ProviderUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0, provider: 'mistralai' };
}

async function* chunksFromReplay(bodyText: string, codec: ToolCallIdCodec): AsyncGenerator<ProviderStreamChunk> {
  let json: unknown = null;
  try {
    json = JSON.parse(bodyText) as unknown;
  } catch {
    json = null;
  }
  const response = providerResponseFromMistral(json, codec);
  if (response.content) {
    yield { type: 'content-delta', delta: response.content };
    yield { type: 'content-done' };
  }
  for (const call of response.toolCalls ?? []) {
    yield { type: 'tool-call-start', id: call.id, name: call.name, extraContent: call.extraContent };
    yield { type: 'tool-call-done', id: call.id, arguments: call.arguments, extraContent: call.extraContent };
  }
  yield { type: 'finish', finishReason: response.finishReason, usage: response.usage };
}

async function readMistralText(result: Awaited<ReturnType<typeof postMistralPredict>>): Promise<string> {
  if (result.response) return result.response.text();
  return result.bodyText;
}

export async function mistralGenerate(
  input: VertexGenerateInput,
  deps: VertexCallDeps = {},
  codec: ToolCallIdCodec = createToolCallIdCodec(),
  stream = true,
): Promise<ProviderResponse> {
  const body = buildMistralRequestBody({
    model: input.request.model || input.descriptor.vertexModel,
    messages: input.request.messages,
    codec,
    tools: input.request.tools,
    temperature: input.request.temperature,
  });
  const scope = scopeFrom(input.request);
  const result = await postMistralPredict({
    ...deps,
    descriptor: input.descriptor,
    body,
    stream,
    signal: input.request.signal,
    runId: scope.runId,
    threadId: scope.threadId,
    relationship: scope.relationship ?? deps.relationship,
  });
  const text = await readMistralText(result);
  const contentType = result.response?.headers.get('content-type') ?? '';
  const response = contentType.includes('text/event-stream') || text.includes('\ndata:') || text.startsWith('data:')
    ? responseFromChunks(parseMistralSse(text, codec))
    : providerResponseFromMistral(JSON.parse(text || '{}') as unknown, codec);
  return {
    ...response,
    metadata: {
      ...response.metadata,
      mode: result.mode,
      traceId: result.traceId,
      region: result.region,
    },
  };
}

function responseFromChunks(chunks: readonly ProviderStreamChunk[]): ProviderResponse {
  let content = '';
  const toolCalls: ProviderToolCallPart[] = [];
  let finish: ProviderFinishReason = 'stop';
  let usage = emptyUsage();
  let malformed = 0;
  for (const chunk of chunks) {
    if (chunk.type === 'content-delta') content += chunk.delta;
    if (chunk.type === 'tool-call-start') {
      const existing = toolCalls.find((call) => call.id === chunk.id);
      if (existing) existing.name = chunk.name;
      else toolCalls.push({ id: chunk.id, name: chunk.name, arguments: {}, extraContent: chunk.extraContent });
    }
    if (chunk.type === 'tool-call-done') {
      const existing = toolCalls.find((call) => call.id === chunk.id);
      if (existing) {
        existing.arguments = chunk.arguments;
        if (chunk.extraContent) existing.extraContent = chunk.extraContent;
      } else {
        toolCalls.push({ id: chunk.id, name: '', arguments: chunk.arguments, extraContent: chunk.extraContent });
      }
    }
    if (chunk.type === 'finish') {
      finish = chunk.finishReason;
      usage = chunk.usage;
    }
    if (chunk.type === 'error' && chunk.code === 'malformed_tool_calls') malformed += 1;
  }
  const response: ProviderResponse = {
    content: content || null,
    finishReason: finish,
    usage,
    metadata: { malformed_tool_calls: malformed },
  };
  if (toolCalls.length > 0) response.toolCalls = toolCalls;
  return response;
}

export async function mistralStream(
  input: VertexGenerateInput,
  deps: VertexCallDeps = {},
  codec: ToolCallIdCodec = createToolCallIdCodec(),
): Promise<AsyncIterable<ProviderStreamChunk>> {
  const body = buildMistralRequestBody({
    model: input.request.model || input.descriptor.vertexModel,
    messages: input.request.messages,
    codec,
    tools: input.request.tools,
    temperature: input.request.temperature,
  });
  const scope = scopeFrom(input.request);
  const result = await postMistralPredict({
    ...deps,
    descriptor: input.descriptor,
    body,
    stream: true,
    signal: input.request.signal,
    runId: scope.runId,
    threadId: scope.threadId,
    relationship: scope.relationship ?? deps.relationship,
  });
  if (result.mode === 'recorded_vertex_replay' || !result.response) {
    return chunksFromReplay(result.bodyText, codec);
  }
  const text = await result.response.text();
  const contentType = result.response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream') || text.includes('data:')) {
    return (async function* parsed() {
      yield* parseMistralSse(text, codec);
    })();
  }
  return chunksFromReplay(text, codec);
}

export async function mistralDecide<const Q extends DecisionQuestions>(
  input: VertexDecideInput<Q>,
  deps: VertexCallDeps = {},
): Promise<DecisionResult<Q>> {
  const prompt = buildDecisionRubricPrompt(input.request);
  const generated = await mistralGenerate({
    descriptor: input.descriptor,
    config: input.config,
    request: {
      model: input.descriptor.vertexModel,
      temperature: 0,
      responseFormat: { type: 'json' },
      signal: input.request.signal,
      messages: [
        { role: 'system', content: 'Reply with the JSON rubric only.' },
        { role: 'user', content: prompt },
      ],
    },
  }, deps, createToolCallIdCodec(), false);
  return parseDecisionRubric(
    generated.content ?? '',
    input.request,
    input.descriptor.vertexModel,
    generated.usage,
  );
}
