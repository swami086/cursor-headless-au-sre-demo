import type { PackedExports, PackedMeta } from '@standardagents/spec';
import { definePrompt } from '@standardagents/spec';
import { z } from 'zod';

import { defineDomainSpecialist } from '../../../src/agent-pkg/agents/sreAgents.ts';

export const PACKED_AT = 1_731_288_100_000;

export const __meta: PackedMeta = {
  packageId: 'standardagent-redis-tf',
  version: '0.1.0',
  entryAgents: [],
  packedAt: PACKED_AT,
};

const incidentArgs = z.object({
  alert_summary: z.string(),
  service_name: z.string(),
});

const redisTfTools = [
  'describe_graph_ontology',
  'expand_node_neighborhood',
  'query_trace_attribute_diff_and_exemplar',
  'inspect_linked_code_and_iac',
] as const;

const redis_tf_prompt_small = definePrompt({
  name: 'redis_tf_prompt_small',
  toolDescription: 'Redis and Terraform investigator (US Mistral small)',
  model: 'vertex_mistral_small_us',
  prompt: [
    { type: 'include', prompt: 'shared_sre_rules' },
    { type: 'text', content: 'Investigate Redis memory and Terraform redis.tf links; cite graph evidence.\n' },
    { type: 'text', content: '\nAlert: {{alert_summary}}\nService: {{service_name}}\n' },
  ],
  tools: [...redisTfTools],
  parallelToolCalls: false,
  includePastTools: true,
  requiredSchema: incidentArgs,
  hooks: ['cap_specialist_history', 'audit_tool_started', 'audit_tool_done', 'sanitize_untrusted_strings'],
});

const redis_tf_prompt_eu = definePrompt({
  name: 'redis_tf_prompt_eu',
  toolDescription: 'Redis and Terraform investigator (EU Mistral small)',
  model: 'vertex_mistral_small_eu',
  prompt: redis_tf_prompt_small.prompt,
  tools: [...redisTfTools],
  parallelToolCalls: false,
  includePastTools: true,
  requiredSchema: incidentArgs,
  hooks: ['cap_specialist_history', 'audit_tool_started', 'audit_tool_done', 'sanitize_untrusted_strings'],
});

const redis_tf_prompt_frontier = definePrompt({
  name: 'redis_tf_prompt_frontier',
  toolDescription: 'Redis and Terraform investigator (Gemini frontier)',
  model: 'vertex_gemini_pro',
  prompt: redis_tf_prompt_small.prompt,
  tools: [...redisTfTools],
  parallelToolCalls: false,
  includePastTools: true,
  requiredSchema: incidentArgs,
  hooks: ['cap_specialist_history', 'audit_tool_started', 'audit_tool_done', 'sanitize_untrusted_strings'],
});

const redisSpecialists = defineDomainSpecialist({
  specialistId: 'redis_tf_specialist',
  description: 'Redis and Terraform infrastructure investigator',
  promptPrefix: 'redis_tf_prompt',
});

export const agents = {
  redis_tf_specialist_small: async () => redisSpecialists['redis_tf_specialist_small'],
  redis_tf_specialist_eu: async () => redisSpecialists['redis_tf_specialist_eu'],
  redis_tf_specialist_frontier: async () => redisSpecialists['redis_tf_specialist_frontier'],
} as const satisfies PackedExports['agents'];

export const prompts = {
  redis_tf_prompt_small: async () => redis_tf_prompt_small,
  redis_tf_prompt_eu: async () => redis_tf_prompt_eu,
  redis_tf_prompt_frontier: async () => redis_tf_prompt_frontier,
} as const satisfies PackedExports['prompts'];

export const handlers = {} as const satisfies PackedExports['handlers'];
export const tools = {} as const satisfies PackedExports['tools'];
export const models = {} as const satisfies PackedExports['models'];
export const hooks = {} as const satisfies PackedExports['hooks'];
export const effects = {} as const satisfies NonNullable<PackedExports['effects']>;

const packed: PackedExports = {
  agents,
  handlers,
  prompts,
  tools,
  models,
  hooks,
  effects,
  __meta,
};

export default packed;
