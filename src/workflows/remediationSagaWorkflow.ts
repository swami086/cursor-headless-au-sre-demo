import {
  condition,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';

export interface RemediationSagaInput {
  readonly run_id: string;
  readonly incident_id: string;
  readonly candidate_id: string;
  readonly proposal_hash: string;
  readonly policy_hash: string;
  readonly expected_snapshot_hash: string;
  readonly expected_red_button_generation: number;
  readonly patch_spec: {
    readonly file_path: string;
    readonly address: string;
    readonly post_image_scalar: number;
  };
  readonly pre_image_scalar: number;
  readonly undo_spec: string;
  readonly canary: {
    readonly service_name: string;
    readonly metric_name: string;
    readonly threshold: number;
  };
}

export interface SagaActivities {
  recheckDrift(input: {
    run_id: string;
    expected_snapshot_hash: string;
    expected_red_button_generation: number;
    proposal_hash: string;
  }): Promise<{ ok: true } | { ok: false; phase: 'STOPPED_KILL_SWITCH' | 'BLOCKED_POLICY_DENY' }>;
  applyHcledit(input: {
    run_id: string;
    file_path: string;
    address: string;
    pre_image_scalar: string;
    post_image_scalar: string;
  }): Promise<{ applied: boolean }>;
  readCanary(input: {
    service_name: string;
    metric_name: string;
    threshold: number;
  }): Promise<{ post_apply: number | null; pass: boolean }>;
  restorePreImage(input: { run_id: string; file_path: string }): Promise<void>;
  appendPhase(input: { run_id: string; phase: string }): Promise<void>;
}

const activities = proxyActivities<SagaActivities>({
  startToCloseTimeout: '30s',
  scheduleToCloseTimeout: '2m',
  retry: {
    maximumAttempts: 3,
  },
});

const approveSignal = defineSignal<[{ actor: string; approved_at: string }]>('approve');
const rejectSignal = defineSignal<[{ actor: string; reason: string }]>('reject');
const redButtonSignal = defineSignal<[{ red_button_generation: number }]>('red_button');

export async function remediationSagaWorkflow(input: RemediationSagaInput): Promise<void> {
  let approved = false;
  let rejected = false;
  let redPressed = false;

  setHandler(approveSignal, () => {
    approved = true;
  });
  setHandler(rejectSignal, () => {
    rejected = true;
  });
  setHandler(redButtonSignal, () => {
    redPressed = true;
  });

  await activities.appendPhase({ run_id: input.run_id, phase: 'AWAITING_HUMAN' });

  const gotSignal = await condition(() => approved || rejected || redPressed, '24h');
  if (!gotSignal) {
    await activities.appendPhase({ run_id: input.run_id, phase: 'HANDOFF_FAILED' });
    return;
  }
  if (rejected) {
    await activities.appendPhase({ run_id: input.run_id, phase: 'REJECTED_BY_HUMAN' });
    return;
  }
  if (redPressed) {
    await activities.appendPhase({ run_id: input.run_id, phase: 'STOPPED_KILL_SWITCH' });
    return;
  }

  await activities.appendPhase({ run_id: input.run_id, phase: 'RECHECK_RED_BUTTON_AND_SNAPSHOT' });
  const drift = await activities.recheckDrift({
    run_id: input.run_id,
    expected_snapshot_hash: input.expected_snapshot_hash,
    expected_red_button_generation: input.expected_red_button_generation,
    proposal_hash: input.proposal_hash,
  });
  if (!drift.ok) {
    await activities.appendPhase({ run_id: input.run_id, phase: drift.phase });
    return;
  }

  await activities.appendPhase({ run_id: input.run_id, phase: 'REMEDIATION_APPLYING' });
  const applyResult = await activities.applyHcledit({
    run_id: input.run_id,
    file_path: input.patch_spec.file_path,
    address: input.patch_spec.address,
    pre_image_scalar: String(input.pre_image_scalar),
    post_image_scalar: String(input.patch_spec.post_image_scalar),
  });
  void applyResult;

  await activities.appendPhase({ run_id: input.run_id, phase: 'CANARY_VERIFYING' });
  const canary = await activities.readCanary(input.canary);
  if (canary.post_apply != null && canary.post_apply <= input.canary.threshold) {
    await activities.appendPhase({ run_id: input.run_id, phase: 'SYMPTOM_VERIFIED_CLOSED' });
    return;
  }

  await activities.appendPhase({ run_id: input.run_id, phase: 'SAGA_COMPENSATING' });
  await activities.restorePreImage({
    run_id: input.run_id,
    file_path: input.patch_spec.file_path,
  });
  await activities.appendPhase({ run_id: input.run_id, phase: 'SAGA_ROLLED_BACK' });
}
