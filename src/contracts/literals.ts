export const REVERSIBLE_ACTION_CLASSES = [
  'restart_pod',
  'scale_out',
  'rollback_stateless_deploy',
  'toggle_feature_flag',
  'drain_node',
  'archive_logs',
] as const;

export const FOREVER_HUMAN_ACTION_CLASSES = [
  'modify_stateful_db_config',
  'modify_iam_policy',
  'delete_storage',
  'modify_network_acl',
  'patch_terraform_resource',
] as const;

export const INCIDENT_PHASES = [
  'RECEIVED',
  'STAGE_1_DETECTED',
  'STAGE_2_INVESTIGATING',
  'STAGE_3_PROPOSING',
  'STAGE_4_VALIDATING',
  'STAGE_5_POLICY_EVAL',
  'AWAITING_HUMAN',
  'ESCALATED_NO_VALID_FIX',
  'BLOCKED_POLICY_DENY',
  'REJECTED_BY_HUMAN',
  'RECHECK_RED_BUTTON_AND_SNAPSHOT',
  'STOPPED_KILL_SWITCH',
  'SIMULATED_ACTUATION',
  'SYMPTOM_VERIFIED_CLOSED',
  'HANDOFF_FAILED',
  'COST_CEILING_BREACHED',
  'REMEDIATION_APPLYING',
  'CANARY_VERIFYING',
  'SAGA_COMPENSATING',
  'SAGA_ROLLED_BACK',
] as const;

export const ACTIVE_APPLY_PHASES = [
  'STAGE_1_DETECTED',
  'STAGE_2_INVESTIGATING',
  'STAGE_3_PROPOSING',
  'STAGE_4_VALIDATING',
  'STAGE_5_POLICY_EVAL',
  'AWAITING_HUMAN',
  'RECHECK_RED_BUTTON_AND_SNAPSHOT',
  'SIMULATED_ACTUATION',
  'REMEDIATION_APPLYING',
  'CANARY_VERIFYING',
  'SAGA_COMPENSATING',
] as const satisfies readonly (typeof INCIDENT_PHASES)[number][];

export const KNOWN_SPECIALIST_IDS = [
  'telemetry_k8s',
  'change_ast',
  'ops_jira_governance',
] as const;

export const KNOWN_SYMPTOM_METRICS = [
  'http.server.error_rate',
  'http.server.p99_ms',
  'db.client.connections.wait_ms',
  'pgbouncer.active_clients',
  'redis.evicted_keys_per_sec',
] as const;

export const CANONICAL_ALIAS_KEYS = [
  'service',
  'repo',
  'commit_sha',
  'trace_id',
  'jira_issue',
  'k8s_workload',
  'tf_address',
  'pull_request',
] as const;

export const CAUSAL_EDGE_KINDS = [
  'DEPENDS_ON',
  'DEPLOYED_COMMIT',
  'VALIDATED_BY_CI',
  'BUILT_FROM_PR',
  'TOUCHED_DEFINITION',
  'CONSTRAINED_BY_ISSUE',
  'HAS_RUNBOOK',
  'FIRED_ON',
  'PROVISIONED_BY_TF',
  'CAUSAL_CANDIDATE',
] as const;

export const TEMPORAL_TASK_QUEUES = [
  'sre-remediation',
  'cartography-sync',
] as const;
