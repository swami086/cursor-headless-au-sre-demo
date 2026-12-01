export {
  assertZeroClusterCredentials,
  ZeroClusterCredentialError,
} from './credentialGuard.ts';
export type { CredentialAttestation } from './credentialGuard.ts';

export {
  Gate1Validator,
  POOL_PATTERN,
  UNVERIFIED_ROLLBACK_RISKS,
  commitMatches,
  hasSchemaMigration,
  shaListed,
  validateSyntaxOnly,
} from './gate1Validator.ts';

export { assertSafeWorkspacePath } from './pathGuard.ts';

export {
  loadScenarioPackRegistry,
  listScenarioPresets,
  loadScenarioYamlFile,
  celCheckExpression,
  type ScenarioPackRegistry,
  type ScenarioPresetInfo,
  type YamlDiagnostic,
} from './scenarioPackLoader.ts';

export { HclEditPatcher } from './hclEditPatcher.ts';

export { WebhookCleanser, migrateWebhookSqlite, parseQuantityMi } from './webhookCleanser.ts';

export { CorrelationEngine, type CorrelationEdge, type CorrelationNode } from './correlationEngine.ts';

export { evaluatePolicy, PolicyEngine } from './policyEngine.ts';

export {
  SimulatedEffectRunner,
  SymptomComparator,
} from './simulatedEffectRunner.ts';
export type {
  SimulatedActuationRequest,
  SimulatedActuationResult,
} from './simulatedEffectRunner.ts';

export {
  DEFAULT_SQLITE_PATH,
  RUN_RETENTION_LIMIT,
  THREAD_STATUSES,
  WEBSOCKET_TICKET_TTL_MS,
  decideActuation,
  normalizeActuationCheck,
  openRuntimeStateStore,
} from './runtimeStateStore.ts';
export type {
  ActuationCheckInput,
  OpenRuntimeStateStoreOptions,
  RuntimeStateStore,
  ThreadMessageRecord,
  ThreadRecord,
  ThreadStatus,
  TicketRedeemResult,
} from './runtimeStateStore.ts';

export { createControlPlane } from './controlPlaneFacade.ts';
export type { CreateControlPlaneDeps } from './controlPlaneFacade.ts';

export { createTelemetrySink } from './telemetrySinkAdapter.ts';
