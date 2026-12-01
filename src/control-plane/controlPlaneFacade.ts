import { resolve } from 'node:path';

import type {
  AtomicActuationCheckRequest,
  ControlPlanePort,
  Gate1ValidationRequest,
  IngestWebhookRequest,
  PolicyEvaluationRequest,
  ReadOnlyContextGraphPort,
  RedButtonCommand,
  RemediationSagaSignalRequest,
} from '../contracts/ports.ts';
import type {
  RemediationSagaInput,
  TerraformPatchApplyRequest,
  TerraformPatchPreviewRequest,
} from '../contracts/schemas.ts';
import { CorrelationEngine } from './correlationEngine.ts';
import { Gate1Validator } from './gate1Validator.ts';
import { HclEditPatcher } from './hclEditPatcher.ts';
import { evaluatePolicy } from './policyEngine.ts';
import type { RuntimeStateStore } from './runtimeStateStore.ts';
import { DEFAULT_SQLITE_PATH } from './runtimeStateStore.ts';
import {
  listScenarioPresets,
  loadScenarioPackRegistry,
  loadScenarioYamlFile,
  type ScenarioPackRegistry,
} from './scenarioPackLoader.ts';
import { WebhookCleanser } from './webhookCleanser.ts';

export interface CreateControlPlaneDeps {
  readonly graph: ReadOnlyContextGraphPort;
  readonly store: RuntimeStateStore;
  readonly gate1?: Gate1Validator;
  readonly registry?: ScenarioPackRegistry;
  readonly demoRoot?: string;
  readonly sqlitePath?: string;
}

async function temporalClientStart(input: RemediationSagaInput): Promise<{ workflow_id: string }> {
  const address = process.env.TEMPORAL_ADDRESS;
  if (!address) throw new Error('TEMPORAL_ADDRESS unset');
  const { Client, Connection } = await import('@temporalio/client');
  const connection = await Connection.connect({ address });
  const client = new Client({ connection, namespace: 'default' });
  const workflowId = `remediation-${input.run_id}`;
  await client.workflow.start('remediationSagaWorkflow', {
    taskQueue: 'sre-remediation',
    workflowId,
    args: [input],
  });
  return { workflow_id: workflowId };
}

async function temporalClientSignal(request: RemediationSagaSignalRequest): Promise<void> {
  const address = process.env.TEMPORAL_ADDRESS;
  if (!address) throw new Error('TEMPORAL_ADDRESS unset');
  const { Client, Connection } = await import('@temporalio/client');
  const connection = await Connection.connect({ address });
  const client = new Client({ connection, namespace: 'default' });
  const handle = client.workflow.getHandle(request.workflow_id);
  const { signal: name, ...payload } = request.signal;
  await handle.signal(name, payload);
}

/** Production `ControlPlanePort` — declarative Ring 3 facade. */
export function createControlPlane(deps: CreateControlPlaneDeps): ControlPlanePort {
  const registry = deps.registry ?? loadScenarioPackRegistry({ demoRoot: deps.demoRoot });
  const gate1 = deps.gate1 ?? new Gate1Validator({ registry });
  const { graph, store } = deps;
  const demoRoot = registry.demoRoot;
  const patcher = new HclEditPatcher(demoRoot);
  const sqlitePath = resolve(deps.sqlitePath ?? DEFAULT_SQLITE_PATH);
  const cleanser = new WebhookCleanser(registry, sqlitePath);
  void new CorrelationEngine(registry.policies);

  return {
    validateCandidatesGate1(request: Gate1ValidationRequest) {
      return gate1.validateAll(request.ranked, graph, request.context_snapshot_hash);
    },
    evaluatePolicyStage5(request: PolicyEvaluationRequest) {
      return Promise.resolve(
        evaluatePolicy(
          request.candidate,
          request.validation,
          request.pack_id,
          request.red_button,
          request.snapshot_hash,
        ),
      );
    },
    getRedButtonState: () => store.getRedButtonState(),
    tripRedButton: (command: RedButtonCommand) => store.tripRedButton(command),
    resetRedButton: (command: RedButtonCommand) => store.resetRedButton(command),
    runAtomicActuationCheck: (request: AtomicActuationCheckRequest) =>
      store.runAtomicActuationCheck(request),
    previewTerraformPatch(request: TerraformPatchPreviewRequest) {
      return patcher.previewAttributePatch(request);
    },
    applyTerraformPatch(request: TerraformPatchApplyRequest) {
      return patcher.applyAttributePatchToFile(request);
    },
    listScenarioPresets() {
      return Promise.resolve(listScenarioPresets(registry));
    },
    loadScenarioYaml(filePath: string) {
      return Promise.resolve(loadScenarioYamlFile(registry, filePath));
    },
    ingestWebhookEvent(request: IngestWebhookRequest) {
      return Promise.resolve(cleanser.ingestEvent(request));
    },
    listQuarantinedEvents() {
      return Promise.resolve(cleanser.listQuarantined());
    },
    startRemediationSaga(input: RemediationSagaInput) {
      if (!process.env.TEMPORAL_ADDRESS) {
        return Promise.reject(new Error('TEMPORAL_ADDRESS unset'));
      }
      return temporalClientStart(input);
    },
    signalRemediationSaga(request: RemediationSagaSignalRequest) {
      if (!process.env.TEMPORAL_ADDRESS) {
        return Promise.reject(new Error('TEMPORAL_ADDRESS unset'));
      }
      return temporalClientSignal(request);
    },
  };
}
