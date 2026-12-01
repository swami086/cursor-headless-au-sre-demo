import { defineModel } from '@standardagents/spec';

import {
  vertex_gemini_pro as vertex_gemini_pro_factory,
  vertex_mistral_small_eu as vertex_mistral_small_eu_factory,
  vertex_mistral_small_us as vertex_mistral_small_us_factory,
} from '../../contracts/providers.ts';

const MISTRAL_INPUT_USD_PER_1M = 0.1;
const MISTRAL_OUTPUT_USD_PER_1M = 0.3;
const GEMINI_UNCACHED_INPUT_USD_PER_1M = 2;
const GEMINI_CACHED_INPUT_USD_PER_1M = 0.2;
const GEMINI_OUTPUT_USD_PER_1M = 12;

export const vertex_mistral_small_us = defineModel({
  name: 'vertex_mistral_small_us',
  provider: vertex_mistral_small_us_factory,
  model: 'mistral-small-2503',
  inputPrice: MISTRAL_INPUT_USD_PER_1M,
  outputPrice: MISTRAL_OUTPUT_USD_PER_1M,
  fallbacks: ['vertex_mistral_small_eu'],
  capabilities: {
    supportsToolCalls: true,
    supportsJsonMode: true,
  },
});

export const vertex_mistral_small_eu = defineModel({
  name: 'vertex_mistral_small_eu',
  provider: vertex_mistral_small_eu_factory,
  model: 'mistral-small-2503',
  inputPrice: MISTRAL_INPUT_USD_PER_1M,
  outputPrice: MISTRAL_OUTPUT_USD_PER_1M,
  fallbacks: ['vertex_mistral_small_us'],
  capabilities: {
    supportsToolCalls: true,
    supportsJsonMode: true,
  },
});

export const vertex_gemini_pro = defineModel({
  name: 'vertex_gemini_pro',
  provider: vertex_gemini_pro_factory,
  model: 'gemini-3.1-pro-preview',
  inputPrice: GEMINI_UNCACHED_INPUT_USD_PER_1M,
  cachedPrice: GEMINI_CACHED_INPUT_USD_PER_1M,
  outputPrice: GEMINI_OUTPUT_USD_PER_1M,
  capabilities: {
    supportsToolCalls: true,
    supportsJsonMode: true,
  },
});
