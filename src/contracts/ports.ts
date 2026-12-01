import type {
  CandidateProposal,
  Gate1ValidationResult,
  LlmTelemetryTick,
  PolicyDecision,
  PolicyPackId,
  PolicyManifest,
  RankedCandidatesResult,
  RedButtonState,
  RemediationSagaInput,
  RemediationSagaSignal,
  ScenarioPackManifest,
  SreStreamEvent,
  SymptomMetric,
  TerraformPatchApplyRequest,
  TerraformPatchPreviewRequest,
  TerraformPatchPreviewResult,
  TopologyGraphEnvelope,
} from './schemas.ts';

export interface GraphQueryEnvelope<T> {
  readonly data: T;
  readonly truncated: boolean;
  readonly graph_query_ms: number;
  readonly row_count: number;
}

export interface QueryOtelErrorSpansArgs {
  readonly intent: string;
  readonly service_name: string;
  readonly deployment_sha?: string;
  readonly limit?: number;
}

export interface OtelErrorSpanRow {
  readonly trace_id: string;
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly service_name: string;
  readonly span_name: string;
  readonly duration_ms: number;
  readonly status_code: 'STATUS_CODE_ERROR' | 'STATUS_CODE_OK';
  readonly status_message: string | null;
  readonly http_status_code: number | null;
  readonly deployment_sha: string;
}

export interface QueryServiceMetricsAndK8sArgs {
  readonly intent: string;
  readonly service_name: string;
  readonly metric_names?: readonly SymptomMetric[];
}

export interface ServiceMetricRow {
  readonly metric_name: SymptomMetric;
  readonly metric_value: number;
  readonly unit: string;
  readonly service_name: string;
}

export interface K8sWorkloadSnapshot {
  readonly node_id: string;
  readonly replicas: number;
  readonly deployment_sha: string;
}

export interface ServiceMetricsAndK8sData {
  readonly metrics: readonly ServiceMetricRow[];
  readonly workload: K8sWorkloadSnapshot | null;
}

export interface QueryRecentDeploymentsAndPrsArgs {
  readonly intent: string;
  readonly service_name: string;
  readonly limit?: number;
}

export interface DeploymentNodeRow {
  readonly node_id: string;
  readonly commit_sha: string;
  readonly title: string;
  readonly status: string;
}

export interface PullRequestNodeRow {
  readonly node_id: string;
  readonly commit_sha: string;
  readonly title: string;
  readonly status: string;
}

export interface RecentDeploymentsAndPrsData {
  readonly deployments: readonly DeploymentNodeRow[];
  readonly pull_requests: readonly PullRequestNodeRow[];
}

export interface QueryCiPipelineRunArgs {
  readonly intent: string;
  readonly pipeline_node_id: string;
}

export interface CiPipelineJobRow {
  readonly job_name: string;
  readonly step_order: number;
  readonly env_flags: Readonly<Record<string, string>>;
  readonly exit_code: number;
  readonly log_excerpt: string;
}

export interface CiPipelineRunData {
  readonly pipeline_node_id: string;
  readonly jobs: readonly CiPipelineJobRow[];
}

export interface DiffOrbitSymbolAcrossCommitsArgs {
  readonly intent: string;
  readonly symbol_fqn: string;
  readonly file_path: string;
  readonly from_commit: string;
  readonly to_commit: string;
}

export interface OrbitSymbolDiffData {
  readonly symbol_fqn: string;
  readonly file_path: string;
  readonly from_commit: string;
  readonly to_commit: string;
  readonly from_excerpt: string;
  readonly to_excerpt: string;
}

export interface QueryServiceConstraintsAndJiraArgs {
  readonly intent: string;
  readonly service_node_id: string;
}

export interface ServiceConstraintRow {
  readonly node_id: string;
  readonly max_client_conn: number;
  readonly reserved_other_services: number;
}

export interface JiraIssueRow {
  readonly node_id: string;
  readonly title: string;
  readonly status: string;
}

export interface ServiceConstraintsAndJiraData {
  readonly constraints: readonly ServiceConstraintRow[];
  readonly issues: readonly JiraIssueRow[];
}

export interface ReadOperationalRunbookArgs {
  readonly intent: string;
  readonly runbook_node_id: string;
}

export interface OperationalRunbookData {
  readonly node_id: string;
  readonly title: string;
  readonly body: string;
}

export interface ContextSnapshotMetadata {
  readonly context_snapshot_hash: string;
  readonly commit_shas: readonly string[];
  readonly captured_at: string;
  readonly generation_id?: string;
}

export interface GraphOntologyData {
  readonly node_kinds: readonly string[];
  readonly edge_kinds: readonly string[];
}

export interface ExpandNodeNeighborhoodArgs {
  readonly intent: string;
  readonly root_node_id: string;
  readonly hop: number;
}

export interface InspectLinkedCodeAndIacArgs {
  readonly intent: string;
  readonly node_id: string;
}

export interface LinkedCodeAndIacData {
  readonly node_id: string;
  readonly file_path: string | null;
  readonly symbol_fqn: string | null;
  readonly tf_address: string | null;
}

export interface QueryTraceAttributeDiffArgs {
  readonly intent: string;
  readonly mode: 'deploy_sha' | 'time_window' | 'single_cohort_summary';
  readonly service_name: string;
  readonly deploy_shas?: readonly [string, string];
}

export interface TraceAttributeShift {
  readonly name: string;
  readonly delta: number;
}

export interface TraceExemplarChain {
  readonly trace_id: string;
  readonly span_ids: readonly string[];
}

export interface TraceAttributeDiffData {
  readonly shifted_attributes: readonly TraceAttributeShift[];
  readonly exemplars: readonly TraceExemplarChain[];
}

export interface GetTopologyGraphArgs {
  readonly intent: string;
  readonly root_node_id: string;
  readonly hop: number;
  readonly generation_id?: string;
}

export interface ReadOnlyContextGraphPort {
  query_otel_error_spans(
    args: QueryOtelErrorSpansArgs,
  ): Promise<GraphQueryEnvelope<readonly OtelErrorSpanRow[]>>;
  query_service_metrics_and_k8s(
    args: QueryServiceMetricsAndK8sArgs,
  ): Promise<GraphQueryEnvelope<ServiceMetricsAndK8sData>>;
  query_recent_deployments_and_prs(
    args: QueryRecentDeploymentsAndPrsArgs,
  ): Promise<GraphQueryEnvelope<RecentDeploymentsAndPrsData>>;
  query_ci_pipeline_run(
    args: QueryCiPipelineRunArgs,
  ): Promise<GraphQueryEnvelope<CiPipelineRunData>>;
  diff_orbit_symbol_across_commits(
    args: DiffOrbitSymbolAcrossCommitsArgs,
  ): Promise<GraphQueryEnvelope<OrbitSymbolDiffData>>;
  query_service_constraints_and_jira(
    args: QueryServiceConstraintsAndJiraArgs,
  ): Promise<GraphQueryEnvelope<ServiceConstraintsAndJiraData>>;
  read_operational_runbook(
    args: ReadOperationalRunbookArgs,
  ): Promise<GraphQueryEnvelope<OperationalRunbookData>>;
  getSnapshotMetadata(): Promise<ContextSnapshotMetadata>;
  describe_graph_ontology?(
    args: { readonly intent: string },
  ): Promise<GraphQueryEnvelope<GraphOntologyData>>;
  expand_node_neighborhood?(
    args: ExpandNodeNeighborhoodArgs,
  ): Promise<GraphQueryEnvelope<TopologyGraphEnvelope>>;
  inspect_linked_code_and_iac?(
    args: InspectLinkedCodeAndIacArgs,
  ): Promise<GraphQueryEnvelope<LinkedCodeAndIacData>>;
  query_trace_attribute_diff_and_exemplar?(
    args: QueryTraceAttributeDiffArgs,
  ): Promise<GraphQueryEnvelope<TraceAttributeDiffData>>;
  get_topology_graph?(
    args: GetTopologyGraphArgs,
  ): Promise<GraphQueryEnvelope<TopologyGraphEnvelope>>;
}

export interface Gate1ValidationRequest {
  readonly ranked: RankedCandidatesResult;
  readonly context_snapshot_hash: string;
}

export interface PolicyEvaluationRequest {
  readonly candidate: CandidateProposal;
  readonly validation: Gate1ValidationResult;
  readonly pack_id: PolicyPackId;
  readonly red_button: RedButtonState;
  readonly snapshot_hash: string;
}

export interface RedButtonCommand {
  readonly actor: string;
  readonly reason: string;
  readonly run_id: string | null;
}

export interface AtomicActuationCheckRequest {
  readonly run_id: string;
  readonly proposal_hash: string;
  readonly expected_red_button_generation: number;
  readonly context_snapshot_hash: string;
}

export interface AtomicActuationCheckResult {
  readonly outcome: 'clean' | 'STOPPED_KILL_SWITCH' | 'PROPOSAL_HASH_MISMATCH';
  readonly red_button_generation: number;
  readonly context_snapshot_hash: string;
  readonly proposal_hash: string;
}

export interface ScenarioPresetSummary {
  readonly id: string;
  readonly label: string;
  readonly serviceNodeId: string;
}

export interface QuarantinedEventRow {
  readonly id: number;
  readonly source: string;
  readonly received_at: string;
  readonly reason_code: string;
  readonly detail: string;
}

export interface IngestWebhookRequest {
  readonly source: string;
  readonly delivery_id: string;
  readonly body: unknown;
}

export type IngestWebhookResult =
  | { readonly status: 'staged' | 'duplicate' }
  | { readonly status: 'quarantine'; readonly reason_code: string };

export interface ScenarioYamlLoad {
  readonly scenario: ScenarioPackManifest;
  readonly policies: readonly PolicyManifest[];
}

export interface RemediationSagaHandle {
  readonly workflow_id: string;
}

export interface RemediationSagaSignalRequest {
  readonly workflow_id: string;
  readonly signal: RemediationSagaSignal;
}

export interface ControlPlanePort {
  validateCandidatesGate1(
    request: Gate1ValidationRequest,
  ): Promise<readonly Gate1ValidationResult[]>;
  evaluatePolicyStage5(request: PolicyEvaluationRequest): Promise<PolicyDecision>;
  getRedButtonState(): Promise<RedButtonState>;
  tripRedButton(command: RedButtonCommand): Promise<RedButtonState>;
  resetRedButton(command: RedButtonCommand): Promise<RedButtonState>;
  runAtomicActuationCheck(
    request: AtomicActuationCheckRequest,
  ): Promise<AtomicActuationCheckResult>;
  previewTerraformPatch?(
    request: TerraformPatchPreviewRequest,
  ): Promise<TerraformPatchPreviewResult>;
  applyTerraformPatch?(
    request: TerraformPatchApplyRequest,
  ): Promise<TerraformPatchPreviewResult>;
  listScenarioPresets?(): Promise<readonly ScenarioPresetSummary[]>;
  loadScenarioYaml?(filePath: string): Promise<ScenarioYamlLoad>;
  ingestWebhookEvent?(request: IngestWebhookRequest): Promise<IngestWebhookResult>;
  listQuarantinedEvents?(): Promise<readonly QuarantinedEventRow[]>;
  startRemediationSaga?(input: RemediationSagaInput): Promise<RemediationSagaHandle>;
  signalRemediationSaga?(request: RemediationSagaSignalRequest): Promise<void>;
}

export interface TelemetrySinkPort {
  recordLlmCall(tick: LlmTelemetryTick): Promise<void>;
  emitIncidentEvent(event: SreStreamEvent): Promise<void>;
}
