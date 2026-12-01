import { createHash } from 'node:crypto';

import type { SpecialistFinding } from '../contracts/schemas.ts';
import { SpecialistFindingSchema } from '../contracts/schemas.ts';

/** Preset A CUJ findings when specialist PromptSide is not yet loaded into SpecPackage. */
export const PRESET_A_FINDINGS = {
  telemetry_k8s: SpecialistFindingSchema.parse({
    specialist_id: 'telemetry_k8s',
    summary: 'OTel wait_ms + active clients show PgBouncer saturation; propose scale_out 3→6.',
    cited_node_ids: ['svc:checkout-service', 'dbproxy:pgbouncer'],
    cited_commits: ['sha_418'],
    evidence_trace_ids: ['trace-otel-checkout-1'],
    proposed_candidates: [{
      action_classes: ['scale_out'],
      target_node_id: 'svc:checkout-service',
      parameters: { replicas: 6 },
      hint: 'scale_out replicas 3→6 under sha_418 pool=80',
    }],
  }),
  change_ast: SpecialistFindingSchema.parse({
    specialist_id: 'change_ast',
    summary: 'MAX_POOL_SIZE 40→80 on sha_418 (PR #418, MOCK_DB=true CI); propose rollback to sha_417.',
    cited_node_ids: ['svc:checkout-service', 'deploy:891', 'pipeline:8812', 'pr:418'],
    cited_commits: ['sha_417', 'sha_418'],
    evidence_trace_ids: ['diff-MAX_POOL_SIZE'],
    proposed_candidates: [{
      action_classes: ['rollback_stateless_deploy'],
      target_node_id: 'svc:checkout-service',
      parameters: { to_sha: 'sha_417' },
      hint: 'rollback_stateless_deploy sha_418→sha_417',
    }],
  }),
  ops_jira_governance: SpecialistFindingSchema.parse({
    specialist_id: 'ops_jira_governance',
    summary: 'Jira PLAT-1092 + runbook RB-DB-04: PgBouncer max_client_conn=200, 40 reserved → 160 available.',
    cited_node_ids: ['jira:PLAT-1092', 'runbook:RB-DB-04', 'dbproxy:pgbouncer'],
    cited_commits: ['sha_418'],
    evidence_trace_ids: ['jira-PLAT-1092'],
    proposed_candidates: [],
  }),
} as const satisfies Record<string, SpecialistFinding>;

export function cannedFindingFor(relationship: string): SpecialistFinding {
  const finding = PRESET_A_FINDINGS[relationship as keyof typeof PRESET_A_FINDINGS];
  if (finding) return finding;
  return PRESET_A_FINDINGS.ops_jira_governance;
}

export function proposalHashFor(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}
