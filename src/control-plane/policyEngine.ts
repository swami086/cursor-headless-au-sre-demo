import { createHash } from 'node:crypto';

import {
  FOREVER_HUMAN_ACTION_CLASSES,
  PolicyDecisionSchema,
  REVERSIBLE_ACTION_CLASSES,
  type ActionClass,
  type CandidateProposal,
  type Gate1ValidationResult,
  type PolicyDecision,
  type PolicyPackId,
  type PolicyReasonCode,
  type RedButtonState,
} from '../contracts/schemas.ts';

const KNOWN_ACTIONS = new Set<string>([
  ...REVERSIBLE_ACTION_CLASSES,
  ...FOREVER_HUMAN_ACTION_CLASSES,
]);

const FOREVER = new Set<string>(FOREVER_HUMAN_ACTION_CLASSES);

const LEVEL3_ALLOW = new Set<ActionClass>([
  'rollback_stateless_deploy',
  'toggle_feature_flag',
]);

const PACK_MAX: Record<PolicyPackId, 2 | 3> = {
  'v1-level2-default': 2,
  'v2-level3-reversible': 3,
};

const POLICY_PACK_VERSION: Record<PolicyPackId, string> = {
  'v1-level2-default': sha256Hex('v1-level2-default|max=2|allow='),
  'v2-level3-reversible': sha256Hex(
    'v2-level3-reversible|max=3|allow=rollback_stateless_deploy,toggle_feature_flag',
  ),
};

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function knownClasses(classes: readonly ActionClass[]): ActionClass[] {
  return classes.filter((cls) => KNOWN_ACTIONS.has(cls));
}

function level2Rule(classes: readonly ActionClass[]): string {
  if (classes.length === 1 && classes[0] === 'rollback_stateless_deploy') {
    return 'reversible.rollback.level2';
  }
  const primary = classes[0];
  return primary ? `reversible.${primary}.level2` : 'reversible.missing_class.level2';
}

function level3AllowRule(classes: readonly ActionClass[]): string {
  if (classes.length === 1 && classes[0] === 'rollback_stateless_deploy') {
    return 'reversible.rollback.level3';
  }
  if (classes.length === 1 && classes[0] === 'toggle_feature_flag') {
    return 'reversible.toggle_feature_flag.level3';
  }
  return 'reversible.level3.bounded';
}

export function evaluatePolicy(
  candidate: CandidateProposal,
  validation: Gate1ValidationResult,
  packId: PolicyPackId,
  redButton: RedButtonState,
  snapshotHash: string,
): PolicyDecision {
  const packMax = PACK_MAX[packId];
  const packVersion = POLICY_PACK_VERSION[packId];
  const raw = candidate.action_classes.map((cls) => String(cls));
  const echoKnown = knownClasses(candidate.action_classes);

  const finish = (input: {
    decision: PolicyDecision['decision'];
    reason_code: PolicyReasonCode;
    rule_id: string;
    max_autonomy_level: 2 | 3;
    action_classes: readonly ActionClass[];
  }): PolicyDecision => {
    const input_snapshot_hash = sha256Hex(canonical({
      action_classes: [...input.action_classes],
      candidate_id: candidate.candidate_id,
      gate1_status: validation.gate1_status,
      policy_pack_id: packId,
      policy_pack_version: packVersion,
      proposal_hash: candidate.proposal_hash,
      red_button_generation: redButton.red_button_generation,
      red_button_status: redButton.status,
      snapshot_hash: snapshotHash,
      validation_snapshot: validation.context_snapshot_hash,
    }));
    return PolicyDecisionSchema.parse({
      decision: input.decision,
      reason_code: input.reason_code,
      rule_id: input.rule_id,
      policy_pack_id: packId,
      policy_pack_version: packVersion,
      max_autonomy_level: input.max_autonomy_level,
      input_snapshot_hash,
      candidate_id: candidate.candidate_id,
      action_classes: [...input.action_classes],
    });
  };

  if (redButton.status === 'TRIPPED') {
    return finish({
      decision: 'deny',
      reason_code: 'KILL_SWITCH_TRIPPED',
      rule_id: 'kill_switch.tripped',
      max_autonomy_level: packMax,
      action_classes: echoKnown.length > 0 ? echoKnown : candidate.action_classes,
    });
  }

  const forever = candidate.action_classes.filter((cls) => FOREVER.has(cls));
  if (forever.length > 0) {
    return finish({
      decision: 'require_human',
      reason_code: 'FOREVER_HUMAN_REQUIRE_HUMAN',
      rule_id: 'permanent_human.irreversible_or_iam',
      max_autonomy_level: 2,
      action_classes: forever,
    });
  }

  if (raw.some((cls) => !KNOWN_ACTIONS.has(cls))) {
    if (echoKnown.length === 0) {
      throw new Error('UNKNOWN_ACTION_CLASS');
    }
    return finish({
      decision: 'require_human',
      reason_code: 'UNKNOWN_ACTION_CLASS',
      rule_id: 'permanent_human.unknown_class',
      max_autonomy_level: 2,
      action_classes: echoKnown,
    });
  }

  if (candidate.predeclared_undo_command.trim() === '') {
    return finish({
      decision: 'deny',
      reason_code: 'MISSING_UNDO_COMMAND',
      rule_id: 'reversible.missing_undo',
      max_autonomy_level: 2,
      action_classes: candidate.action_classes,
    });
  }

  if (packId === 'v1-level2-default') {
    return finish({
      decision: 'require_human',
      reason_code: 'REVERSIBLE_LEVEL2_REQUIRE_HUMAN',
      rule_id: level2Rule(candidate.action_classes),
      max_autonomy_level: 2,
      action_classes: candidate.action_classes,
    });
  }

  const allowed = candidate.action_classes.every((cls) => LEVEL3_ALLOW.has(cls));
  if (allowed) {
    return finish({
      decision: 'allow',
      reason_code: 'REVERSIBLE_LEVEL3_ALLOW',
      rule_id: level3AllowRule(candidate.action_classes),
      max_autonomy_level: 3,
      action_classes: candidate.action_classes,
    });
  }

  const blocking = candidate.action_classes.find((cls) => !LEVEL3_ALLOW.has(cls));
  return finish({
    decision: 'require_human',
    reason_code: 'REVERSIBLE_LEVEL2_REQUIRE_HUMAN',
    rule_id: `reversible.${blocking ?? 'bounded'}.level3_capped`,
    max_autonomy_level: 2,
    action_classes: candidate.action_classes,
  });
}

export class PolicyEngine {
  evaluate(
    candidate: CandidateProposal,
    validation: Gate1ValidationResult,
    packId: PolicyPackId,
    redButton: RedButtonState,
    snapshotHash: string,
  ): PolicyDecision {
    return evaluatePolicy(candidate, validation, packId, redButton, snapshotHash);
  }
}
