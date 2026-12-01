import type { DecisionQuestions, DecisionResult, ProviderResponse, ProviderStreamChunk } from '@standardagents/spec';

import type { VertexDecideInput, VertexGenerateInput, VertexTransport } from '../../contracts/providers.ts';
import { geminiDecide, geminiGenerate, geminiStream } from './vertexGeminiProvider.ts';
import { mistralDecide, mistralGenerate, mistralStream, type ToolCallIdCodec, createToolCallIdCodec } from './vertexMistralProvider.ts';
import { AbortRegistry, RegionalTokenBucket, type VertexCallDeps } from './vertexFetch.ts';

export interface VertexRuntime extends VertexTransport {
  readonly abortRegistry: AbortRegistry;
  readonly bucket: RegionalTokenBucket;
  readonly codec: ToolCallIdCodec;
}

export function createVertexTransport(deps: VertexCallDeps = {}): VertexRuntime {
  const abortRegistry = deps.abortRegistry ?? new AbortRegistry();
  const bucket = deps.bucket ?? new RegionalTokenBucket();
  const codec = createToolCallIdCodec();
  const shared: VertexCallDeps = { ...deps, abortRegistry, bucket };
  return {
    abortRegistry,
    bucket,
    codec,
    generate(input: VertexGenerateInput): Promise<ProviderResponse> {
      if (input.descriptor.transport === 'genai') return geminiGenerate(input, shared);
      return mistralGenerate(input, shared, codec);
    },
    stream(input: VertexGenerateInput): Promise<AsyncIterable<ProviderStreamChunk>> {
      if (input.descriptor.transport === 'genai') return geminiStream(input, shared);
      return mistralStream(input, shared, codec);
    },
    decide<const Q extends DecisionQuestions>(input: VertexDecideInput<Q>): Promise<DecisionResult<Q>> {
      if (input.descriptor.transport === 'genai') return geminiDecide(input, shared);
      return mistralDecide(input, shared);
    },
  };
}
