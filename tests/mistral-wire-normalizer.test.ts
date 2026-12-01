import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProviderAssistantMessage } from '@standardagents/spec';

import { vertex_mistral_small_eu, vertex_mistral_small_us } from '../src/contracts/providers.ts';
import {
  geminiClientOptions,
  geminiGenerateConfig,
  replayThoughtSignature,
  toolCallFromGeminiPart,
} from '../src/runtime/providers/vertexGeminiProvider.ts';
import {
  buildMistralRequestBody,
  coalesceConsecutiveRoles,
  createToolCallIdCodec,
  stripAtVersion,
} from '../src/runtime/providers/vertexMistralProvider.ts';
import { postMistralPredict, RegionalTokenBucket } from '../src/runtime/providers/vertexFetch.ts';
import {
  COST_CEILING_CALLS,
  priceTokenUsage,
  TelemetryCollector,
  type LlmCallInput,
} from '../src/runtime/telemetryCollector.ts';

const UUID = '550e8400-e29b-41d4-a716-446655440000';
const env = {
  MOCK_VERTEX: '0',
  GOOGLE_CLOUD_PROJECT: 'demo-project',
} as NodeJS.ProcessEnv;
const auth = { async getAccessToken(): Promise<string> { return 'test-token'; } };
const sleep = async (): Promise<void> => {};

function tick(overrides: Partial<LlmCallInput> = {}): LlmCallInput {
  return {
    run_id: 'run',
    thread_id: 'thread',
    execution_mode: 'frontier',
    model: 'gemini-3.1-pro-preview',
    model_definition: 'vertex_gemini_pro',
    call_kind: 'parent_step',
    uncached_input_tokens: 1,
    cached_input_tokens: 0,
    visible_output_tokens: 1,
    reasoning_tokens: 0,
    region: 'global',
    ...overrides,
  };
}

test('UUID toolCallId round-trips through 9-char Base62', () => {
  const codec = createToolCallIdCodec();
  const short = codec.encode(UUID);
  assert.match(short, /^[a-zA-Z0-9]{9}$/);
  assert.notEqual(short, UUID.replaceAll('-', '').slice(0, 9));
  assert.equal(codec.decode(short), UUID);
  assert.equal(codec.encode(UUID), short);
});

test('adjacent roles coalesce and @version is stripped', () => {
  assert.equal(stripAtVersion('mistral-small-2503@2025-07-01'), 'mistral-small-2503');
  const coalesced = coalesceConsecutiveRoles([
    { role: 'user', content: 'one' },
    { role: 'user', content: 'two' },
    { role: 'assistant', content: 'three' },
    { role: 'assistant', content: 'four' },
    { role: 'tool', content: 'a', tool_call_id: '1' },
    { role: 'tool', content: 'b', tool_call_id: '2' },
  ]);
  assert.equal(coalesced.length, 4);
  assert.equal(coalesced[0]?.content, 'one\ntwo');
  assert.equal(coalesced[1]?.content, 'three\nfour');
  assert.equal(coalesced[2]?.role, 'tool');
  assert.equal(coalesced[3]?.content, 'b');

  const codec = createToolCallIdCodec();
  const body = buildMistralRequestBody({
    model: 'mistral-small-2503@001',
    codec,
    messages: [
      { role: 'user', content: 'alpha' },
      { role: 'user', content: 'beta' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: UUID, name: 'query_otel_error_spans', arguments: { intent: 'errors' } }],
      },
    ],
  });
  assert.equal(body.model, 'mistral-small-2503');
  assert.equal(body.messages[0]?.content, 'alpha\nbeta');
  assert.equal(body.messages[1]?.tool_calls?.[0]?.id, codec.encode(UUID));
  assert.match(body.messages[1]?.tool_calls?.[0]?.id ?? '', /^[a-zA-Z0-9]{9}$/);
});

test('Full Small fails over from us-central1 to europe-west4', async () => {
  const urls: string[] = [];
  const result = await postMistralPredict({
    descriptor: vertex_mistral_small_us.vertex,
    body: { model: 'mistral-small-2503', messages: [] },
    stream: false,
    env,
    auth,
    sleep,
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('us-central1')) return new Response('quota', { status: 429 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(urls.length, 2);
  assert.match(urls[0] ?? '', /locations\/us-central1\//);
  assert.match(urls[1] ?? '', /locations\/europe-west4\//);
  assert.equal(result.mode, 'live');
  assert.equal(result.region, 'europe-west4');
});

test('Hybrid specialist primary region is europe-west4', async () => {
  const urls: string[] = [];
  const result = await postMistralPredict({
    descriptor: vertex_mistral_small_eu.vertex,
    body: { model: 'mistral-small-2503', messages: [] },
    stream: false,
    env,
    auth,
    sleep,
    fetchImpl: async (input) => {
      urls.push(String(input));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(urls.length, 1);
  assert.match(urls[0] ?? '', /locations\/europe-west4\//);
  assert.equal(result.mode, 'live');
  assert.equal(result.region, 'europe-west4');
});

test('second HTTP 429 selects recorded replay', async () => {
  let calls = 0;
  const result = await postMistralPredict({
    descriptor: vertex_mistral_small_us.vertex,
    body: { model: 'mistral-small-2503', messages: [] },
    stream: false,
    env,
    auth,
    sleep,
    fetchImpl: async () => {
      calls += 1;
      return new Response('quota', { status: 429 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.mode, 'recorded_vertex_replay');
  assert.equal(result.traceId, 'default-mistral');
  assert.equal(result.attempts.filter((attempt) => attempt.status === 429).length, 2);
});

test('MOCK_VERTEX replays without a live fetch', async () => {
  let calls = 0;
  const result = await postMistralPredict({
    descriptor: vertex_mistral_small_eu.vertex,
    body: { model: 'mistral-small-2503', messages: [] },
    stream: false,
    env: { ...env, MOCK_VERTEX: '1' },
    fetchImpl: async () => {
      calls += 1;
      return new Response('no', { status: 500 });
    },
  });
  assert.equal(calls, 0);
  assert.equal(result.mode, 'recorded_vertex_replay');
  assert.equal(result.traceId, 'default-mistral-eu');
});

test('thoughtSignature round-trips onto the next Gemini tool turn', () => {
  const captured = toolCallFromGeminiPart({
    thoughtSignature: 'sig-abc',
    functionCall: { id: 'call-1', name: 'query_otel_error_spans', args: { intent: 'errors' } },
  }, 0);
  assert.equal(captured.toolCall.extraContent?.['thoughtSignature'], 'sig-abc');
  assert.equal(captured.reasoningDetail?.format, 'google-gemini-v1');
  assert.equal(captured.reasoningDetail?.data, 'sig-abc');
  const assistant: ProviderAssistantMessage = {
    role: 'assistant',
    content: null,
    toolCalls: [captured.toolCall],
    reasoningDetails: captured.reasoningDetail ? [captured.reasoningDetail] : [],
  };
  const contents = replayThoughtSignature([
    assistant,
    { role: 'tool', toolCallId: 'call-1', toolName: 'query_otel_error_spans', content: '{}' },
  ]);
  const part = contents.find((content) => content.role === 'model')?.parts?.find((item) => item.functionCall);
  assert.equal(part?.thoughtSignature, 'sig-abc');
  const fromDetails = replayThoughtSignature([{
    role: 'assistant',
    content: null,
    toolCalls: [{ id: 'call-1', name: 'query_otel_error_spans', arguments: { intent: 'errors' } }],
    reasoningDetails: [{ type: 'encrypted', format: 'google-gemini-v1', data: 'sig-abc', id: 'call-1' }],
  }]);
  const detailPart = fromDetails[0]?.parts?.find((item) => item.functionCall);
  assert.equal(detailPart?.thoughtSignature, 'sig-abc');

  const options = geminiClientOptions('propane-galaxy-498403-n8');
  assert.equal(options.vertexai, true);
  assert.equal(options.location, 'global');
  const config = geminiGenerateConfig({ temperature: 0, json: true });
  assert.equal(config.thinkingConfig?.thinkingLevel, 'LOW');
  assert.equal(Object.hasOwn(config, 'responseLogprobs'), false);
});

test('thoughtsTokenCount is priced at $12 per 1M', () => {
  assert.equal(priceTokenUsage({
    model_definition: 'vertex_gemini_pro',
    uncached_input_tokens: 0,
    cached_input_tokens: 0,
    visible_output_tokens: 0,
    reasoning_tokens: 1_000_000,
  }), 12);
});

test('COST_CEILING_BREACHED above 14 calls or 55000 tokens', async () => {
  const byCalls = new TelemetryCollector();
  for (let index = 0; index < COST_CEILING_CALLS; index += 1) {
    const recorded = await byCalls.record(tick({ run_id: 'calls' }));
    assert.equal(recorded.ceiling, 'ok');
  }
  const breached = await byCalls.record(tick({ run_id: 'calls' }));
  assert.equal(breached.ceiling, 'COST_CEILING_BREACHED');
  assert.equal(breached.calls, 15);

  const atLimit = await new TelemetryCollector().record(tick({
    run_id: 'tokens-ok',
    uncached_input_tokens: 55_000,
    visible_output_tokens: 0,
  }));
  assert.equal(atLimit.ceiling, 'ok');

  const over = await new TelemetryCollector().record(tick({
    run_id: 'tokens-over',
    uncached_input_tokens: 55_001,
    visible_output_tokens: 0,
  }));
  assert.equal(over.ceiling, 'COST_CEILING_BREACHED');
});

test('regional bucket holds 45 QPM independently per region', () => {
  const bucket = new RegionalTokenBucket();
  const now = 1_700_000_000_000;
  const limits = { qpm: 45, tpm: 160_000 };
  for (let index = 0; index < 45; index += 1) {
    assert.equal(bucket.tryConsume('us-central1', 1, limits, now).ok, true);
  }
  assert.equal(bucket.tryConsume('us-central1', 1, limits, now).ok, false);
  assert.equal(bucket.tryConsume('europe-west4', 1, limits, now).ok, true);
});
