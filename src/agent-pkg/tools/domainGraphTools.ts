import { defineTool } from '@standardagents/spec';
import type { ThreadState } from '@standardagents/spec';
import { z } from 'zod';

import { SymptomMetricSchema } from '../../contracts/schemas.ts';

async function postContextGraphQuery(
  state: ThreadState,
  method: string,
  body: Record<string, unknown>,
): Promise<string> {
  const base = await state.instanceEnv?.('CONTROL_PLANE_BASE_URL');
  if (!base) {
    return JSON.stringify({ error: 'CONTROL_PLANE_BASE_URL is not configured on the runtime instance' });
  }
  const url = `${base.replace(/\/$/, '')}/api/context-graph/query/${method}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    return JSON.stringify({
      error: `context_graph_query_failed`,
      status: response.status,
      method,
      body: text,
    });
  }
  return text;
}

const intentSchema = z.string().min(1).describe('Short human-readable description of why this query is being run');

export const query_otel_error_spans = defineTool({
  description: 'Read-only query of OpenTelemetry error spans for a service from the governed context graph.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    service_name: z.string().min(1),
    deployment_sha: z.string().optional(),
    limit: z.number().int().positive().max(50).optional(),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_otel_error_spans', args);
    return { status: 'success', result };
  },
});

export const query_service_metrics_and_k8s = defineTool({
  description: 'Read-only service symptom metrics and Kubernetes workload snapshot.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    service_name: z.string().min(1),
    metric_names: z.array(SymptomMetricSchema).optional(),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_service_metrics_and_k8s', args);
    return { status: 'success', result };
  },
});

export const query_recent_deployments_and_prs = defineTool({
  description: 'Read-only recent deployments and pull requests for a service.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    service_name: z.string().min(1),
    limit: z.number().int().positive().max(50).optional(),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_recent_deployments_and_prs', args);
    return { status: 'success', result };
  },
});

export const query_ci_pipeline_run = defineTool({
  description: 'Read-only CI pipeline step log excerpt and env flags for a pipeline node.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    pipeline_node_id: z.string().min(1),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_ci_pipeline_run', args);
    return { status: 'success', result };
  },
});

export const diff_orbit_symbol_across_commits = defineTool({
  description: 'Read-only Orbit AST symbol diff between two commits for a file path.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    symbol_fqn: z.string().min(1),
    file_path: z.string().min(1),
    from_commit: z.string().min(1),
    to_commit: z.string().min(1),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'diff_orbit_symbol_across_commits', args);
    return { status: 'success', result };
  },
});

export const query_service_constraints_and_jira = defineTool({
  description: 'Read-only upstream capacity constraints and linked Jira issues for a service node.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    service_node_id: z.string().min(1),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_service_constraints_and_jira', args);
    return { status: 'success', result };
  },
});

export const read_operational_runbook = defineTool({
  description: 'Read-only operational runbook body for a runbook node id.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    runbook_node_id: z.string().min(1),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'read_operational_runbook', args);
    return { status: 'success', result };
  },
});

export const describe_graph_ontology = defineTool({
  description: 'Read-only graph node and edge kind ontology from the governed context graph.',
  progressArgument: 'intent',
  args: z.object({ intent: intentSchema }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'describe_graph_ontology', args);
    return { status: 'success', result };
  },
});

export const expand_node_neighborhood = defineTool({
  description: 'Read-only causal-path neighborhood slice (stored ops.causal_paths) for a root node.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    root_node_id: z.string().min(1),
    hop: z.number().int().min(1).max(8),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'expand_node_neighborhood', args);
    return { status: 'success', result };
  },
});

export const inspect_linked_code_and_iac = defineTool({
  description: 'Read-only linked code symbol and Terraform address for a graph node.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    node_id: z.string().min(1),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'inspect_linked_code_and_iac', args);
    return { status: 'success', result };
  },
});

export const query_trace_attribute_diff_and_exemplar = defineTool({
  description: 'Read-only trace attribute shift summary and exemplar chains for a service.',
  progressArgument: 'intent',
  args: z.object({
    intent: intentSchema,
    mode: z.enum(['deploy_sha', 'time_window', 'single_cohort_summary']),
    service_name: z.string().min(1),
    deploy_shas: z.array(z.string().min(1)).length(2).optional(),
  }),
  execute: async (state, args) => {
    const result = await postContextGraphQuery(state, 'query_trace_attribute_diff_and_exemplar', args);
    return { status: 'success', result };
  },
});
