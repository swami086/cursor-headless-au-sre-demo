import { z } from 'zod';

import {
  CAUSAL_EDGE_KINDS,
  CANONICAL_ALIAS_KEYS,
  FOREVER_HUMAN_ACTION_CLASSES,
  INCIDENT_PHASES,
  REVERSIBLE_ACTION_CLASSES,
} from './literals.ts';

export {
  FOREVER_HUMAN_ACTION_CLASSES,
  INCIDENT_PHASES,
  REVERSIBLE_ACTION_CLASSES,
} from './literals.ts';

export const ExecutionModeSchema = z.enum(['small', 'hybrid', 'frontier']);

export const PolicyPackIdSchema = z.enum([
  'v1-level2-default',
  'v2-level3-reversible',
]);

const ACTION_CLASSES = [
  ...REVERSIBLE_ACTION_CLASSES,
  ...FOREVER_HUMAN_ACTION_CLASSES,
] as const;

export const ActionClassSchema = z.enum(ACTION_CLASSES);

export const SymptomMetricSchema = z.string().min(1);

export const IncidentPhaseSchema = z.enum(INCIDENT_PHASES);

export const SpecialistIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

const parametersSchema = z.record(z.string(), z.unknown());

export const ActionHintSchema = z.object({
  action_classes: z.array(ActionClassSchema).min(1),
  target_node_id: z.string().min(1),
  parameters: parametersSchema,
  hint: z.string().min(1),
  predeclared_undo_command: z.string().min(1).optional(),
});

export const SpecialistFindingSchema = z.object({
  specialist_id: SpecialistIdSchema,
  summary: z.string().min(1),
  cited_node_ids: z.array(z.string().min(1)),
  cited_commits: z.array(z.string().min(1)),
  evidence_trace_ids: z.array(z.string().min(1)),
  proposed_candidates: z.array(ActionHintSchema),
});

export const CandidateProposalSchema = z.object({
  candidate_id: z.string().min(1),
  proposing_specialist: SpecialistIdSchema,
  action_classes: z.array(ActionClassSchema).min(1),
  target_node_id: z.string().min(1),
  parameters: parametersSchema,
  cited_node_ids: z.array(z.string().min(1)),
  cited_commits: z.array(z.string().min(1)),
  evidence_trace_ids: z.array(z.string().min(1)),
  predeclared_undo_command: z.string(),
  symptom_metric: SymptomMetricSchema,
  proposal_hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const RankedCandidateSchema = z.object({
  rank: z.number().int().positive(),
  root_cause_fit: z.number().min(0).max(1),
  probability_source: z.literal('structured_rubric'),
  logprobs_available: z.literal(false),
  candidate: CandidateProposalSchema,
});

export const RankedCandidatesResultSchema = z.object({
  execution_mode: ExecutionModeSchema,
  synthesis_model: z.string().min(1),
  ranked_candidates: z.array(RankedCandidateSchema),
});

export const Gate1StatusSchema = z.enum(['GATE_PASSED', 'GATE_FAILED']);

export const Gate1ValidationResultSchema = z.object({
  candidate_id: z.string().min(1),
  rank: z.number().int().positive(),
  action_classes: z.array(ActionClassSchema).min(1),
  target_node_id: z.string().min(1),
  gate1_status: Gate1StatusSchema,
  gate1_syntax_status: z.enum(['passed', 'failed']),
  syntax_valid: z.boolean(),
  gate2_ephemeral_status: z.literal('not_run_poc'),
  gate3_canary_status: z.literal('not_run_poc'),
  violated_constraint_id: z.string().nullable(),
  projected_db_connections: z.number().nullable(),
  connection_ceiling: z.number().nullable(),
  unverified_risks: z.array(z.string()),
  detail: z.string().min(1),
  context_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const PolicyReasonCodeSchema = z.enum([
  'KILL_SWITCH_TRIPPED',
  'REVERSIBLE_LEVEL2_REQUIRE_HUMAN',
  'REVERSIBLE_LEVEL3_ALLOW',
  'FOREVER_HUMAN_REQUIRE_HUMAN',
  'MISSING_UNDO_COMMAND',
  'UNKNOWN_ACTION_CLASS',
]);

export const PolicyDecisionSchema = z.object({
  decision: z.enum(['allow', 'deny', 'require_human']),
  reason_code: PolicyReasonCodeSchema,
  rule_id: z.string().min(1),
  policy_pack_id: PolicyPackIdSchema,
  policy_pack_version: z.string().min(1),
  max_autonomy_level: z.union([z.literal(2), z.literal(3)]),
  input_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
  candidate_id: z.string().min(1),
  action_classes: z.array(ActionClassSchema).min(1),
});

export const RedButtonStateSchema = z.object({
  status: z.enum(['ARMED', 'TRIPPED']),
  red_button_generation: z.number().int().nonnegative(),
  actor: z.string(),
  reason: z.string(),
  updated_at: z.string().min(1),
});

export const LlmCallKindSchema = z.enum([
  'parent_step',
  'specialist_step',
  'decide',
]);

export const VertexModelDefinitionIdSchema = z.enum([
  'vertex_mistral_small_us',
  'vertex_mistral_small_eu',
  'vertex_gemini_pro',
]);

export const LlmTelemetryTickSchema = z.object({
  run_id: z.string().min(1),
  thread_id: z.string().min(1),
  execution_mode: ExecutionModeSchema,
  model: z.string().min(1),
  model_definition: VertexModelDefinitionIdSchema,
  call_kind: LlmCallKindSchema,
  uncached_input_tokens: z.number().int().nonnegative(),
  cached_input_tokens: z.number().int().nonnegative(),
  visible_output_tokens: z.number().int().nonnegative(),
  reasoning_tokens: z.number().int().nonnegative(),
  ttft_ms: z.number().nonnegative(),
  total_llm_ms: z.number().nonnegative(),
  cost_usd: z.number().nonnegative(),
  malformed_tool_calls: z.number().int().nonnegative(),
  out_of_scope_tool_attempts: z.number().int().nonnegative(),
  step_cap_hits: z.number().int().nonnegative(),
  http_429_retries: z.number().int().nonnegative(),
  region: z.string().min(1),
  probability_source: z.literal('structured_rubric').optional(),
  logprobs_available: z.literal(false).optional(),
});

const streamEnvelope = {
  run_id: z.string().min(1),
  at: z.string().min(1),
  seq: z.number().int().nonnegative(),
};

export const StageChangedEventSchema = z.object({
  event: z.literal('stage_changed'),
  ...streamEnvelope,
  from_phase: IncidentPhaseSchema.nullable(),
  to_phase: IncidentPhaseSchema,
});

export const SpecialistHandoffEventSchema = z.object({
  event: z.literal('specialist_handoff'),
  ...streamEnvelope,
  specialist_id: SpecialistIdSchema,
  agent_name: z.string().min(1),
  status: z.enum(['submitted', 'HANDOFF_FAILED']),
  finding: SpecialistFindingSchema.nullable(),
}).superRefine((value, ctx) => {
  if (value.status === 'submitted' && value.finding === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['finding'],
      message: 'submitted handoff requires a SpecialistFinding',
    });
  }
  if (value.status === 'HANDOFF_FAILED' && value.finding !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['finding'],
      message: 'HANDOFF_FAILED carries no finding',
    });
  }
});

export const DecisionRankedEventSchema = z.object({
  event: z.literal('decision_ranked'),
  ...streamEnvelope,
  result: RankedCandidatesResultSchema,
});

export const Gate1ValidatedEventSchema = z.object({
  event: z.literal('gate1_validated'),
  ...streamEnvelope,
  results: z.array(Gate1ValidationResultSchema),
});

export const PolicyEvaluatedEventSchema = z.object({
  event: z.literal('policy_evaluated'),
  ...streamEnvelope,
  decision: PolicyDecisionSchema,
});

export const TelemetryLlmCallEventSchema = z.object({
  event: z.literal('telemetry_llm_call'),
  ...streamEnvelope,
  tick: LlmTelemetryTickSchema,
});

export const ControlRedButtonEventSchema = z.object({
  event: z.literal('control_red_button'),
  ...streamEnvelope,
  action: z.enum(['trip', 'reset']),
  state: RedButtonStateSchema,
});

export const ActuationSimulatedEventSchema = z.object({
  event: z.literal('actuation_simulated'),
  ...streamEnvelope,
  candidate_id: z.string().min(1),
  proposal_hash: z.string().regex(/^[a-f0-9]{64}$/),
  dispatched: z.literal(false),
  cluster_mutations: z.literal(0),
  command: z.string().min(1),
  undo_command: z.string(),
});

export const SymptomCheckedEventSchema = z.object({
  event: z.literal('symptom_checked'),
  ...streamEnvelope,
  candidate_id: z.string().min(1),
  symptom_metric: SymptomMetricSchema,
  mode: z.literal('fixture'),
  max_attempts: z.literal(1),
  cleared: z.boolean(),
  observed_value: z.number(),
});

export const SreStreamEventSchema = z.discriminatedUnion('event', [
  StageChangedEventSchema,
  SpecialistHandoffEventSchema,
  DecisionRankedEventSchema,
  Gate1ValidatedEventSchema,
  PolicyEvaluatedEventSchema,
  TelemetryLlmCallEventSchema,
  ControlRedButtonEventSchema,
  ActuationSimulatedEventSchema,
  SymptomCheckedEventSchema,
]);

const aliasSchema = z.object({
  namespace: z.enum(CANONICAL_ALIAS_KEYS),
  value: z.string().min(1),
});

const graphNodeSchema = z.object({
  node_id: z.string().min(1),
  node_kind: z.string().min(1),
  source_system: z.string().min(1),
  title: z.string().min(1),
  status: z.string().min(1),
  updated_at: z.string().min(1),
  attributes_json: z.string(),
  repo_slug: z.string().nullable(),
  commit_sha: z.string().nullable(),
  file_path: z.string().nullable(),
  symbol_fqn: z.string().nullable(),
  aliases: z.array(aliasSchema),
});

const graphEdgeSchema = z.object({
  edge_id: z.string().min(1),
  source_node_id: z.string().min(1),
  edge_kind: z.enum(CAUSAL_EDGE_KINDS),
  target_node_id: z.string().min(1),
  weight: z.number(),
  metadata_json: z.string(),
});

export const ScenarioPackManifestSchema = z.object({
  apiVersion: z.literal('sre.shipyard.io/v1alpha1'),
  kind: z.literal('ScenarioPack'),
  metadata: z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    serviceNodeId: z.string().min(1),
    policyRefs: z.array(z.string().min(1)),
  }),
  spec: z.object({
    killSwitchAfterMs: z.number().int().nonnegative().optional(),
    terraformFiles: z.array(z.string().min(1)),
    nodes: z.array(graphNodeSchema),
    edges: z.array(graphEdgeSchema),
    codeDefinitions: z.array(z.object({
      fqn: z.string().min(1),
      file_path: z.string().min(1),
      fromCommit: z.string().min(1),
      toCommit: z.string().min(1),
      fromLiteral: z.string(),
      toLiteral: z.string(),
    })),
    events: z.array(z.unknown()),
    specialistFindings: z.record(z.string(), SpecialistFindingSchema),
  }).strict(),
});

export const PolicyManifestSchema = z.object({
  apiVersion: z.literal('sre.shipyard.io/v1alpha1'),
  kind: z.literal('Policy'),
  metadata: z.object({
    id: z.string().min(1),
  }),
  spec: z.object({
    ingestMappings: z.array(z.object({
      source: z.string().min(1),
      eventKind: z.string().min(1),
      cel: z.record(z.string(), z.string()),
    })).optional(),
    correlate: z.object({
      temporalWindowSeconds: z.number().int().nonnegative(),
      maxGraphHops: z.number().int().min(1).max(8),
      sourceEventKinds: z.array(z.string().min(1)),
      targetEventKinds: z.array(z.string().min(1)),
    }),
    gate1: z.object({
      matchActions: z.array(ActionClassSchema).min(1),
      targetNodeKind: z.string().min(1).optional(),
      targetNodeIdPrefix: z.string().min(1).optional(),
      bindings: z.record(z.string(), z.string()),
      variables: z.array(z.object({
        name: z.string().min(1),
        expr: z.string().min(1),
      })),
      invariant: z.string().min(1),
      citation_id: z.string().min(1),
      passTemplate: z.string().min(1),
      failTemplate: z.string().min(1),
    }).optional(),
  }).strict(),
});

export const CloudEventNormalizedDataSchema = z.object({
  eventKind: z.string().min(1),
  aliases: z.array(aliasSchema),
  edges: z.array(graphEdgeSchema),
  attributes: z.record(z.string(), z.unknown()),
});

export const TerraformPatchPreviewRequestSchema = z.object({
  file_path: z.string().min(1),
  address: z.string().min(1),
  pre_image_scalar: z.number(),
  post_image_scalar: z.number(),
  expected_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const TerraformPatchPreviewResultSchema = z.object({
  unified_diff: z.string(),
  gate1_status: Gate1StatusSchema,
  detail: z.string().min(1),
});

export const TerraformPatchApplyRequestSchema = TerraformPatchPreviewRequestSchema.extend({
  run_id: z.string().min(1),
});

export const TopologyGraphEnvelopeSchema = z.object({
  generation_id: z.string().min(1),
  root_node_id: z.string().min(1),
  hop: z.number().int().min(1).max(8),
  nodes: z.array(graphNodeSchema),
  edges: z.array(graphEdgeSchema),
  truncated: z.boolean(),
});

export const RemediationSagaInputSchema = z.object({
  run_id: z.string().min(1),
  incident_id: z.string().min(1),
  candidate_id: z.string().min(1),
  proposal_hash: z.string().regex(/^[a-f0-9]{64}$/),
  policy_hash: z.string().regex(/^[a-f0-9]{64}$/),
  expected_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
  expected_red_button_generation: z.number().int().nonnegative(),
  patch_spec: z.object({
    file_path: z.string().min(1),
    address: z.string().min(1),
    post_image_scalar: z.number(),
  }),
  pre_image_scalar: z.number(),
  undo_spec: z.string().min(1),
  canary: z.object({
    service_name: z.string().min(1),
    metric_name: z.string().min(1),
    threshold: z.number(),
  }),
});

export const RemediationSagaSignalSchema = z.discriminatedUnion('signal', [
  z.object({
    signal: z.literal('approve'),
    actor: z.string().min(1),
    approved_at: z.string().min(1),
  }),
  z.object({
    signal: z.literal('reject'),
    actor: z.string().min(1),
    reason: z.string().min(1),
  }),
  z.object({
    signal: z.literal('red_button'),
    red_button_generation: z.number().int().nonnegative(),
  }),
]);

export const ContextCapsuleSchema = z.object({
  incident_id: z.string().min(1),
  run_id: z.string().min(1),
  service_node_id: z.string().min(1),
  context_snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
  causal_spine_subgraph: TopologyGraphEnvelopeSchema,
  truncation_meta: z.object({
    truncated: z.boolean(),
    node_count: z.number().int().nonnegative(),
  }),
  correlated_events: z.array(CloudEventNormalizedDataSchema),
  domain_tags: z.array(z.string().min(1)),
});

export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;
export type PolicyPackId = z.infer<typeof PolicyPackIdSchema>;
export type ActionClass = z.infer<typeof ActionClassSchema>;
export type SymptomMetric = z.infer<typeof SymptomMetricSchema>;
export type IncidentPhase = z.infer<typeof IncidentPhaseSchema>;
export type SpecialistId = z.infer<typeof SpecialistIdSchema>;
export type ActionHint = z.infer<typeof ActionHintSchema>;
export type SpecialistFinding = z.infer<typeof SpecialistFindingSchema>;
export type CandidateProposal = z.infer<typeof CandidateProposalSchema>;
export type RankedCandidate = z.infer<typeof RankedCandidateSchema>;
export type RankedCandidatesResult = z.infer<typeof RankedCandidatesResultSchema>;
export type Gate1Status = z.infer<typeof Gate1StatusSchema>;
export type Gate1ValidationResult = z.infer<typeof Gate1ValidationResultSchema>;
export type PolicyReasonCode = z.infer<typeof PolicyReasonCodeSchema>;
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;
export type RedButtonState = z.infer<typeof RedButtonStateSchema>;
export type LlmCallKind = z.infer<typeof LlmCallKindSchema>;
export type VertexModelDefinitionId = z.infer<typeof VertexModelDefinitionIdSchema>;
export type LlmTelemetryTick = z.infer<typeof LlmTelemetryTickSchema>;
export type StageChangedEvent = z.infer<typeof StageChangedEventSchema>;
export type SpecialistHandoffEvent = z.infer<typeof SpecialistHandoffEventSchema>;
export type DecisionRankedEvent = z.infer<typeof DecisionRankedEventSchema>;
export type Gate1ValidatedEvent = z.infer<typeof Gate1ValidatedEventSchema>;
export type PolicyEvaluatedEvent = z.infer<typeof PolicyEvaluatedEventSchema>;
export type TelemetryLlmCallEvent = z.infer<typeof TelemetryLlmCallEventSchema>;
export type ControlRedButtonEvent = z.infer<typeof ControlRedButtonEventSchema>;
export type ActuationSimulatedEvent = z.infer<typeof ActuationSimulatedEventSchema>;
export type SymptomCheckedEvent = z.infer<typeof SymptomCheckedEventSchema>;
export type SreStreamEvent = z.infer<typeof SreStreamEventSchema>;
export type ScenarioPackManifest = z.infer<typeof ScenarioPackManifestSchema>;
export type PolicyManifest = z.infer<typeof PolicyManifestSchema>;
export type CloudEventNormalizedData = z.infer<typeof CloudEventNormalizedDataSchema>;
export type TerraformPatchPreviewRequest = z.infer<typeof TerraformPatchPreviewRequestSchema>;
export type TerraformPatchPreviewResult = z.infer<typeof TerraformPatchPreviewResultSchema>;
export type TerraformPatchApplyRequest = z.infer<typeof TerraformPatchApplyRequestSchema>;
export type TopologyGraphEnvelope = z.infer<typeof TopologyGraphEnvelopeSchema>;
export type RemediationSagaInput = z.infer<typeof RemediationSagaInputSchema>;
export type RemediationSagaSignal = z.infer<typeof RemediationSagaSignalSchema>;
export type ContextCapsule = z.infer<typeof ContextCapsuleSchema>;
