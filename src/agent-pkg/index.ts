import type { PackedExports, PackedMeta } from '@standardagents/spec';

export const PACKED_AT = 1_731_288_000_000;

export const __meta: PackedMeta = {
  packageId: 'standardagent-sre-governed-loop',
  version: '0.1.0',
  entryAgents: ['sre_loop_small', 'sre_loop_hybrid', 'sre_loop_frontier'],
  packedAt: PACKED_AT,
};

export const agents = {
  sre_loop_small: async () => (await import('./agents/sreAgents.ts')).sre_loop_small,
  sre_loop_hybrid: async () => (await import('./agents/sreAgents.ts')).sre_loop_hybrid,
  sre_loop_frontier: async () => (await import('./agents/sreAgents.ts')).sre_loop_frontier,
  telemetry_k8s_small: async () => (await import('./agents/sreAgents.ts')).specialistAgents.telemetry_k8s_small,
  telemetry_k8s_eu: async () => (await import('./agents/sreAgents.ts')).specialistAgents.telemetry_k8s_eu,
  telemetry_k8s_frontier: async () => (await import('./agents/sreAgents.ts')).specialistAgents.telemetry_k8s_frontier,
  change_ast_small: async () => (await import('./agents/sreAgents.ts')).specialistAgents.change_ast_small,
  change_ast_eu: async () => (await import('./agents/sreAgents.ts')).specialistAgents.change_ast_eu,
  change_ast_frontier: async () => (await import('./agents/sreAgents.ts')).specialistAgents.change_ast_frontier,
  ops_jira_gov_small: async () => (await import('./agents/sreAgents.ts')).specialistAgents.ops_jira_gov_small,
  ops_jira_gov_eu: async () => (await import('./agents/sreAgents.ts')).specialistAgents.ops_jira_gov_eu,
  ops_jira_gov_frontier: async () => (await import('./agents/sreAgents.ts')).specialistAgents.ops_jira_gov_frontier,
} as const satisfies PackedExports['agents'];

export const handlers = {
  sre_stage_coordinator: async () => (await import('./handlers/sreHandlers.ts')).sre_stage_coordinator,
  fail_closed_specialist_peer: async () => (await import('./handlers/sreHandlers.ts')).fail_closed_specialist_peer,
} as const satisfies PackedExports['handlers'];

export const prompts = {
  shared_sre_rules: async () => (await import('./prompts/specialistPrompts.ts')).shared_sre_rules,
  telemetry_k8s_prompt_small: async () => (await import('./prompts/specialistPrompts.ts')).telemetry_k8s_prompt_small,
  telemetry_k8s_prompt_eu: async () => (await import('./prompts/specialistPrompts.ts')).telemetry_k8s_prompt_eu,
  telemetry_k8s_prompt_frontier: async () => (await import('./prompts/specialistPrompts.ts')).telemetry_k8s_prompt_frontier,
  change_ast_prompt_small: async () => (await import('./prompts/specialistPrompts.ts')).change_ast_prompt_small,
  change_ast_prompt_eu: async () => (await import('./prompts/specialistPrompts.ts')).change_ast_prompt_eu,
  change_ast_prompt_frontier: async () => (await import('./prompts/specialistPrompts.ts')).change_ast_prompt_frontier,
  ops_jira_gov_prompt_small: async () => (await import('./prompts/specialistPrompts.ts')).ops_jira_gov_prompt_small,
  ops_jira_gov_prompt_eu: async () => (await import('./prompts/specialistPrompts.ts')).ops_jira_gov_prompt_eu,
  ops_jira_gov_prompt_frontier: async () => (await import('./prompts/specialistPrompts.ts')).ops_jira_gov_prompt_frontier,
} as const satisfies PackedExports['prompts'];

export const tools = {
  query_otel_error_spans: async () => (await import('./tools/domainGraphTools.ts')).query_otel_error_spans,
  query_service_metrics_and_k8s: async () => (await import('./tools/domainGraphTools.ts')).query_service_metrics_and_k8s,
  query_recent_deployments_and_prs: async () => (await import('./tools/domainGraphTools.ts')).query_recent_deployments_and_prs,
  query_ci_pipeline_run: async () => (await import('./tools/domainGraphTools.ts')).query_ci_pipeline_run,
  diff_orbit_symbol_across_commits: async () => (await import('./tools/domainGraphTools.ts')).diff_orbit_symbol_across_commits,
  query_service_constraints_and_jira: async () => (await import('./tools/domainGraphTools.ts')).query_service_constraints_and_jira,
  read_operational_runbook: async () => (await import('./tools/domainGraphTools.ts')).read_operational_runbook,
  describe_graph_ontology: async () => (await import('./tools/domainGraphTools.ts')).describe_graph_ontology,
  expand_node_neighborhood: async () => (await import('./tools/domainGraphTools.ts')).expand_node_neighborhood,
  inspect_linked_code_and_iac: async () => (await import('./tools/domainGraphTools.ts')).inspect_linked_code_and_iac,
  query_trace_attribute_diff_and_exemplar: async () => (
    await import('./tools/domainGraphTools.ts')
  ).query_trace_attribute_diff_and_exemplar,
} as const satisfies PackedExports['tools'];

export const models = {
  vertex_mistral_small_us: async () => (await import('./models/vertexModels.ts')).vertex_mistral_small_us,
  vertex_mistral_small_eu: async () => (await import('./models/vertexModels.ts')).vertex_mistral_small_eu,
  vertex_gemini_pro: async () => (await import('./models/vertexModels.ts')).vertex_gemini_pro,
} as const satisfies PackedExports['models'];

export const hooks = {
  cap_specialist_history: async () => (await import('./hooks/sreHooks.ts')).cap_specialist_history,
  audit_tool_started: async () => (await import('./hooks/sreHooks.ts')).audit_tool_started,
  audit_tool_done: async () => (await import('./hooks/sreHooks.ts')).audit_tool_done,
  sanitize_untrusted_strings: async () => (await import('./hooks/sreHooks.ts')).sanitize_untrusted_strings,
} as const satisfies PackedExports['hooks'];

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
