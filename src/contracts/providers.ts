import type {
  DecisionProviderFactory,
  DecisionProviderInterface,
  DecisionQuestions,
  DecisionRequest,
  DecisionResult,
  ProviderFactory,
  ProviderFactoryConfig,
  ProviderInstance,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamChunk,
} from '@standardagents/spec';

export type {
  DecisionProviderFactory,
  ProviderFactory,
  ProviderFactoryConfig,
} from '@standardagents/spec';

export const VERTEX_IMPLEMENTATION_CONFIG_KEY = 'implementation' as const;

export interface VertexEndpointDescriptor {
  readonly id:
    | 'vertex_mistral_small_us'
    | 'vertex_mistral_small_eu'
    | 'vertex_gemini_pro';
  readonly vertexModel: 'mistral-small-2503' | 'gemini-3.1-pro-preview';
  readonly primaryRegion: 'us-central1' | 'europe-west4' | null;
  readonly fallbackRegion: 'us-central1' | 'europe-west4' | null;
  readonly location: 'us-central1' | 'europe-west4' | 'global';
  readonly fallbackModelDefinition:
    | 'vertex_mistral_small_us'
    | 'vertex_mistral_small_eu'
    | 'vertex_gemini_pro'
    | null;
  readonly thinkingLevel: 'LOW' | null;
  readonly publisher: 'mistralai' | 'google';
  readonly transport: 'streamRawPredict' | 'genai';
  readonly roleLabel: 'untuned-managed baseline' | 'frontier managed';
}

export interface VertexGenerateInput {
  readonly descriptor: VertexEndpointDescriptor;
  readonly config: ProviderFactoryConfig;
  readonly request: ProviderRequest;
}

export interface VertexDecideInput<Q extends DecisionQuestions = DecisionQuestions> {
  readonly descriptor: VertexEndpointDescriptor;
  readonly config: ProviderFactoryConfig;
  readonly request: DecisionRequest<Q>;
}

/** Ring 2 supplies this. Contracts never import the Vertex SDKs. */
export interface VertexTransport {
  generate(input: VertexGenerateInput): Promise<ProviderResponse>;
  stream(input: VertexGenerateInput): Promise<AsyncIterable<ProviderStreamChunk>>;
  decide<const Q extends DecisionQuestions>(
    input: VertexDecideInput<Q>,
  ): Promise<DecisionResult<Q>>;
}

export interface VertexDecisionFactory extends DecisionProviderFactory {
  readonly kind: 'decision';
  readonly vertex: VertexEndpointDescriptor;
}

export interface VertexLlmFactory extends ProviderFactory {
  readonly vertex: VertexEndpointDescriptor;
  readonly decision: VertexDecisionFactory;
}

const vertexMistralSmallUsDescriptor = {
  id: 'vertex_mistral_small_us',
  vertexModel: 'mistral-small-2503',
  primaryRegion: 'us-central1',
  fallbackRegion: 'europe-west4',
  location: 'us-central1',
  fallbackModelDefinition: 'vertex_mistral_small_eu',
  thinkingLevel: null,
  publisher: 'mistralai',
  transport: 'streamRawPredict',
  roleLabel: 'untuned-managed baseline',
} as const satisfies VertexEndpointDescriptor;

const vertexMistralSmallEuDescriptor = {
  id: 'vertex_mistral_small_eu',
  vertexModel: 'mistral-small-2503',
  primaryRegion: 'europe-west4',
  fallbackRegion: 'us-central1',
  location: 'europe-west4',
  fallbackModelDefinition: 'vertex_mistral_small_us',
  thinkingLevel: null,
  publisher: 'mistralai',
  transport: 'streamRawPredict',
  roleLabel: 'untuned-managed baseline',
} as const satisfies VertexEndpointDescriptor;

const vertexGeminiProDescriptor = {
  id: 'vertex_gemini_pro',
  vertexModel: 'gemini-3.1-pro-preview',
  primaryRegion: null,
  fallbackRegion: null,
  location: 'global',
  fallbackModelDefinition: null,
  thinkingLevel: 'LOW',
  publisher: 'google',
  transport: 'genai',
  roleLabel: 'frontier managed',
} as const satisfies VertexEndpointDescriptor;

function isVertexTransport(value: unknown): value is VertexTransport {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['generate'] === 'function'
    && typeof record['stream'] === 'function'
    && typeof record['decide'] === 'function';
}

function missingTransport(id: string, config: ProviderFactoryConfig): Error {
  const fetchState = typeof config.fetch === 'function' ? 'fetch present' : 'fetch absent';
  return new Error(
    `${id} requires config.${VERTEX_IMPLEMENTATION_CONFIG_KEY} (VertexTransport). ${fetchState}.`,
  );
}

function readTransport(
  config: ProviderFactoryConfig,
  id: string,
): VertexTransport | Error {
  const candidate = config[VERTEX_IMPLEMENTATION_CONFIG_KEY];
  if (!isVertexTransport(candidate)) {
    return missingTransport(id, config);
  }
  return candidate;
}

function createVertexProvider(descriptor: VertexEndpointDescriptor): VertexLlmFactory {
  const decisionFn = (config: ProviderFactoryConfig): DecisionProviderInterface => ({
    name: descriptor.id,
    specificationVersion: '1',
    kind: 'decision',
    decide<const Q extends DecisionQuestions>(
      request: DecisionRequest<Q>,
    ): Promise<DecisionResult<Q>> {
      const transport = readTransport(config, descriptor.id);
      if (transport instanceof Error) {
        return Promise.reject(transport);
      }
      return transport.decide({ descriptor, config, request });
    },
  });

  const decision = Object.assign(decisionFn, {
    kind: 'decision' as const,
    vertex: descriptor,
  });

  const llmFn = (config: ProviderFactoryConfig): ProviderInstance => ({
    name: descriptor.id,
    specificationVersion: '1',
    generate(request) {
      const transport = readTransport(config, descriptor.id);
      if (transport instanceof Error) {
        return Promise.reject(transport);
      }
      return transport.generate({ descriptor, config, request });
    },
    stream(request) {
      const transport = readTransport(config, descriptor.id);
      if (transport instanceof Error) {
        return Promise.reject(transport);
      }
      return transport.stream({ descriptor, config, request });
    },
  });

  return Object.assign(llmFn, {
    vertex: descriptor,
    decision,
  });
}

export const vertex_mistral_small_us: VertexLlmFactory = createVertexProvider(
  vertexMistralSmallUsDescriptor,
);

export const vertex_mistral_small_eu: VertexLlmFactory = createVertexProvider(
  vertexMistralSmallEuDescriptor,
);

export const vertex_gemini_pro: VertexLlmFactory = createVertexProvider(
  vertexGeminiProDescriptor,
);
