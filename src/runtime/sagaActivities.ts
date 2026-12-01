import type { ControlPlanePort, ReadOnlyContextGraphPort } from '../contracts/ports.ts';
import type { RuntimeStateStore } from '../control-plane/runtimeStateStore.ts';
import { HclEditPatcher } from '../control-plane/hclEditPatcher.ts';
import { StageChangedEventSchema } from '../contracts/schemas.ts';
import type { DuckDBSnapshotGraphRepository } from '../graph/duckdbSnapshotGraphRepository.ts';
import type { SagaActivities } from '../workflows/remediationSagaWorkflow.ts';

export interface SagaActivityDeps {
  readonly controlPlane: ControlPlanePort;
  readonly graph?: ReadOnlyContextGraphPort;
  readonly store: RuntimeStateStore;
  readonly demoRoot: string;
}

function hasCanaryReader(
  graph: ReadOnlyContextGraphPort | undefined,
): graph is DuckDBSnapshotGraphRepository {
  return graph !== undefined && typeof (graph as DuckDBSnapshotGraphRepository).evaluateCanaryMetric === 'function';
}

export function createSagaActivities(deps: SagaActivityDeps): SagaActivities {
  const patcher = new HclEditPatcher(deps.demoRoot);

  async function appendPhase(input: { run_id: string; phase: string }): Promise<void> {
    const prior = await deps.store.listIncidentEvents(input.run_id);
    const seq = prior.reduce((max, ev) => Math.max(max, ev.seq), -1) + 1;
    const event = StageChangedEventSchema.parse({
      event: 'stage_changed',
      run_id: input.run_id,
      at: new Date().toISOString(),
      seq,
      from_phase: null,
      to_phase: input.phase,
    });
    await deps.store.appendIncidentEvent(event);
  }

  return {
    async recheckDrift(input) {
      const rb = await deps.controlPlane.getRedButtonState();
      if (rb.status === 'TRIPPED' || rb.red_button_generation !== input.expected_red_button_generation) {
        return { ok: false, phase: 'STOPPED_KILL_SWITCH' };
      }
      const check = await deps.controlPlane.runAtomicActuationCheck({
        run_id: input.run_id,
        proposal_hash: input.proposal_hash,
        expected_red_button_generation: input.expected_red_button_generation,
        context_snapshot_hash: input.expected_snapshot_hash,
      });
      if (check.outcome === 'STOPPED_KILL_SWITCH') {
        return { ok: false, phase: 'STOPPED_KILL_SWITCH' };
      }
      if (check.outcome !== 'clean') {
        return { ok: false, phase: 'BLOCKED_POLICY_DENY' };
      }
      return { ok: true };
    },

    async applyHcledit(input) {
      const pre = Number(input.pre_image_scalar);
      const post = Number(input.post_image_scalar);
      if (pre === post) return { applied: false };
      await patcher.applyAttributePatchToFile({
        run_id: input.run_id,
        file_path: input.file_path,
        address: input.address,
        pre_image_scalar: pre,
        post_image_scalar: post,
        expected_snapshot_hash: 'a'.repeat(64),
      });
      return { applied: true };
    },

    async readCanary(input) {
      if (!hasCanaryReader(deps.graph)) {
        return { post_apply: null, pass: false };
      }
      const sample = await deps.graph.evaluateCanaryMetric({
        service_name: input.service_name,
        metric_name: input.metric_name,
        threshold: input.threshold,
      });
      const pass = sample.post_apply != null && sample.post_apply <= input.threshold;
      return { post_apply: sample.post_apply, pass };
    },

    async restorePreImage(input) {
      patcher.restorePreImageBackup(input.run_id, input.file_path);
    },

    appendPhase,
  };
}

export async function startRemediationWorker(
  deps: SagaActivityDeps,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const address = env.TEMPORAL_ADDRESS;
  if (!address) return;

  const { Worker, NativeConnection } = await import('@temporalio/worker');
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bundlePath = join(root, 'dist/workflow-bundle.js');
  const code = readFileSync(bundlePath, 'utf8');
  const connection = await NativeConnection.connect({ address });
  const activities = createSagaActivities(deps);
  const worker = await Worker.create({
    connection,
    namespace: env.TEMPORAL_NAMESPACE ?? 'default',
    taskQueue: 'sre-remediation',
    workflowBundle: { code },
    activities,
  });
  void worker.run();
}
