import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { GraphQueryEnvelope, ReadOnlyContextGraphPort } from '../src/contracts/ports.ts';
import {
  CandidateProposalSchema,
  FOREVER_HUMAN_ACTION_CLASSES,
  Gate1ValidationResultSchema,
  type CandidateProposal,
  type Gate1ValidationResult,
  type RankedCandidate,
  type RedButtonState,
} from '../src/contracts/schemas.ts';
import {
  Gate1Validator,
  PolicyEngine,
  SimulatedEffectRunner,
  WEBSOCKET_TICKET_TTL_MS,
  ZeroClusterCredentialError,
  assertZeroClusterCredentials,
  evaluatePolicy,
  openRuntimeStateStore,
  type RuntimeStateStore,
} from '../src/control-plane/index.ts';
import * as effectModule from '../src/control-plane/simulatedEffectRunner.ts';

const SNAPSHOT = 'a1'.repeat(32);
const HASH_SCALE = 'b2'.repeat(32);
const HASH_ROLLBACK = 'c3'.repeat(32);
const HASH_PRESET_B = 'd4'.repeat(32);
const HASH_OTHER = 'e5'.repeat(32);
const HASH_TOGGLE = 'f6'.repeat(32);

const ARMED: RedButtonState = {
  status: 'ARMED',
  red_button_generation: 0,
  actor: '',
  reason: '',
  updated_at: '2026-11-11T00:00:00.000Z',
};

const PACKS = ['v1-level2-default', 'v2-level3-reversible'] as const;

function envelope<T>(data: T, rowCount: number): GraphQueryEnvelope<T> {
  return { data, truncated: false, graph_query_ms: 1, row_count: rowCount };
}

function unused(name: string): never {
  throw new Error(`unused graph method ${name}`);
}

function fixtureGraph(snapshot: string): ReadOnlyContextGraphPort {
  return {
    query_otel_error_spans() {
      return Promise.reject(unused('query_otel_error_spans'));
    },
    query_service_metrics_and_k8s() {
      return Promise.resolve(envelope({
        metrics: [],
        workload: {
          node_id: 'svc:checkout-service',
          replicas: 3,
          deployment_sha: 'sha_418',
        },
      }, 1));
    },
    query_recent_deployments_and_prs() {
      return Promise.resolve(envelope({
        deployments: [
          { node_id: 'deploy:sha_417', commit_sha: 'sha_417', title: 'v2.14.1', status: 'superseded' },
          { node_id: 'deploy:sha_418', commit_sha: 'sha_418', title: 'v2.14.2', status: 'deployed' },
        ],
        pull_requests: [
          { node_id: 'pr:418', commit_sha: 'sha_418', title: 'raise pool', status: 'merged' },
        ],
      }, 3));
    },
    query_ci_pipeline_run() {
      return Promise.reject(unused('query_ci_pipeline_run'));
    },
    diff_orbit_symbol_across_commits(args) {
      return Promise.resolve(envelope({
        symbol_fqn: args.symbol_fqn,
        file_path: args.file_path,
        from_commit: 'sha_417',
        to_commit: 'sha_418',
        from_excerpt: 'export const MAX_POOL_SIZE = 40;',
        to_excerpt: 'export const MAX_POOL_SIZE = 80;',
      }, 1));
    },
    query_service_constraints_and_jira() {
      return Promise.resolve(envelope({
        constraints: [{
          node_id: 'dbproxy:pgbouncer-orders',
          max_client_conn: 200,
          reserved_other_services: 40,
        }],
        issues: [{ node_id: 'jira:PLAT-1092', title: 'PgBouncer ceiling', status: 'Open' }],
      }, 2));
    },
    read_operational_runbook() {
      return Promise.reject(unused('read_operational_runbook'));
    },
    getSnapshotMetadata() {
      return Promise.resolve({
        context_snapshot_hash: snapshot,
        commit_shas: ['sha_417', 'sha_418'],
        captured_at: '2026-11-11T00:00:00.000Z',
      });
    },
  };
}

function candidate(
  overrides: Partial<CandidateProposal> & Pick<
    CandidateProposal,
    'candidate_id' | 'action_classes' | 'proposal_hash' | 'target_node_id'
  >,
): CandidateProposal {
  return CandidateProposalSchema.parse({
    proposing_specialist: 'change_ast',
    parameters: {},
    cited_node_ids: [overrides.target_node_id],
    cited_commits: ['sha_418'],
    evidence_trace_ids: ['trace-1'],
    predeclared_undo_command: 'rollout undo deployment/checkout-service --to-revision=418',
    symptom_metric: 'pgbouncer.active_clients',
    ...overrides,
  });
}

function rank(item: CandidateProposal, rankNo: number): RankedCandidate {
  return {
    rank: rankNo,
    root_cause_fit: 0.8,
    probability_source: 'structured_rubric',
    logprobs_available: false,
    candidate: item,
  };
}

function passedValidation(item: CandidateProposal): Gate1ValidationResult {
  return Gate1ValidationResultSchema.parse({
    candidate_id: item.candidate_id,
    rank: 1,
    action_classes: item.action_classes,
    target_node_id: item.target_node_id,
    gate1_status: 'GATE_PASSED',
    gate1_syntax_status: 'passed',
    syntax_valid: true,
    gate2_ephemeral_status: 'not_run_poc',
    gate3_canary_status: 'not_run_poc',
    violated_constraint_id: null,
    projected_db_connections: null,
    connection_ceiling: null,
    unverified_risks: [],
    detail: 'fixture',
    context_snapshot_hash: SNAPSHOT,
  });
}

const scaleOut = candidate({
  candidate_id: 'cand-scale',
  proposing_specialist: 'telemetry_k8s',
  action_classes: ['scale_out'],
  target_node_id: 'svc:checkout-service',
  parameters: { replicas: 6 },
  proposal_hash: HASH_SCALE,
  symptom_metric: 'db.client.connections.wait_ms',
});

const rollback = candidate({
  candidate_id: 'cand-rollback',
  action_classes: ['rollback_stateless_deploy'],
  target_node_id: 'svc:checkout-service',
  parameters: { to_sha: 'sha_417' },
  proposal_hash: HASH_ROLLBACK,
  cited_commits: ['sha_417', 'sha_418'],
});

const presetB = candidate({
  candidate_id: 'cand-preset-b',
  proposing_specialist: 'ops_jira_governance',
  action_classes: ['modify_stateful_db_config', 'modify_iam_policy'],
  target_node_id: 'svc:orders-db',
  parameters: { max_client_conn: 400, role: 'roles/cloudsql.admin' },
  cited_node_ids: ['dbproxy:pgbouncer-orders', 'iam:cloudsql-orders-admin'],
  proposal_hash: HASH_PRESET_B,
  predeclared_undo_command: '',
});

async function withStore(
  fn: (store: RuntimeStateStore, clock: { ms: number }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'sre-cp-'));
  const clock = { ms: Date.parse('2026-11-11T00:00:00.000Z') };
  const store = openRuntimeStateStore({
    driver: 'sqlite',
    sqlitePath: join(dir, 'runtime_state.sqlite'),
    now: () => new Date(clock.ms),
  });
  try {
    await fn(store, clock);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('credentialGuard', () => {
  test('returns the simulated credential realm when cluster secrets are absent', () => {
    const attestation = assertZeroClusterCredentials({
      PATH: '/usr/bin',
      HOME: '/Users/swami',
      GOOGLE_APPLICATION_CREDENTIALS: '/secrets/adc.json',
      KUBECONFIG: '   ',
      TF_TOKEN_app: '',
    });
    assert.equal(attestation.credential_realm, 'simulated_zero_cluster_creds');
    assert.equal(attestation.signature_alg, 'sha256');
    assert.match(attestation.signature, /^[a-f0-9]{64}$/);
  });

  test('refuses KUBECONFIG', () => {
    assert.throws(
      () => assertZeroClusterCredentials({ KUBECONFIG: '/tmp/kube/config' }),
      (error: unknown) => {
        assert.ok(error instanceof ZeroClusterCredentialError);
        assert.equal(error.violations.includes('KUBECONFIG'), true);
        return true;
      },
    );
  });

  test('refuses TF_TOKEN_* without echoing the token', () => {
    assert.throws(
      () => assertZeroClusterCredentials({ TF_TOKEN_app: 'super-secret-token' }),
      (error: unknown) => {
        assert.ok(error instanceof ZeroClusterCredentialError);
        assert.equal(error.violations.includes('TF_TOKEN_app'), true);
        assert.equal(error.message.includes('super-secret-token'), false);
        return true;
      },
    );
  });

  test('refuses any env value pointing at ~/.orbit/graph.duckdb', () => {
    assert.throws(
      () => assertZeroClusterCredentials({
        CONTEXT_GRAPH_PATH: '/Users/swami/.orbit/graph.duckdb',
      }),
      (error: unknown) => {
        assert.ok(error instanceof ZeroClusterCredentialError);
        assert.match(error.message, /graph\.duckdb/);
        assert.equal(error.message.includes('/Users/swami/.orbit/graph.duckdb'), false);
        return true;
      },
    );
    assert.throws(
      () => assertZeroClusterCredentials({ DUCK_PATH: '~/.orbit/graph.duckdb' }),
      (error: unknown) => error instanceof ZeroClusterCredentialError,
    );
  });
});

describe('gate1', () => {
  test('rejects scale_out(6) on sha_418 and passes rollback to sha_417', async () => {
    const results = await new Gate1Validator().validateAll({
      execution_mode: 'small',
      synthesis_model: 'vertex_mistral_small_us',
      ranked_candidates: [rank(scaleOut, 1), rank(rollback, 2)],
    }, fixtureGraph(SNAPSHOT), SNAPSHOT);

    const failed = results[0];
    const passed = results[1];
    assert.ok(failed);
    assert.ok(passed);
    assert.equal(failed.gate1_status, 'GATE_FAILED');
    assert.equal(failed.gate1_syntax_status, 'passed');
    assert.equal(failed.syntax_valid, true);
    assert.equal(failed.projected_db_connections, 520);
    assert.equal(failed.connection_ceiling, 200);
    assert.equal(failed.violated_constraint_id, 'jira:PLAT-1092');
    assert.match(failed.detail, /6 \* 80 \+ 40 = 520 > 200/);
    assert.match(failed.detail, /jira:PLAT-1092/);
    assert.equal(failed.gate2_ephemeral_status, 'not_run_poc');
    assert.equal(failed.gate3_canary_status, 'not_run_poc');

    assert.equal(passed.gate1_status, 'GATE_PASSED');
    assert.equal(passed.syntax_valid, true);
    assert.equal(passed.projected_db_connections, 160);
    assert.equal(passed.connection_ceiling, 200);
    assert.equal(passed.violated_constraint_id, null);
    assert.match(passed.detail, /3 \* 40 \+ 40 = 160 <= 200/);
    assert.deepEqual(passed.unverified_risks, [
      'live_traffic_concurrency',
      'production_data_skew',
    ]);
    assert.equal(passed.gate2_ephemeral_status, 'not_run_poc');
    assert.equal(passed.gate3_canary_status, 'not_run_poc');

    const level2 = evaluatePolicy(rollback, passed, 'v1-level2-default', ARMED, SNAPSHOT);
    assert.equal(level2.decision, 'require_human');
    assert.equal(level2.reason_code, 'REVERSIBLE_LEVEL2_REQUIRE_HUMAN');
    assert.equal(level2.rule_id, 'reversible.rollback.level2');
    assert.equal(level2.max_autonomy_level, 2);

    const level3 = new PolicyEngine().evaluate(
      rollback,
      passed,
      'v2-level3-reversible',
      ARMED,
      SNAPSHOT,
    );
    assert.equal(level3.decision, 'allow');
    assert.equal(level3.reason_code, 'REVERSIBLE_LEVEL3_ALLOW');
    assert.equal(level3.rule_id, 'reversible.rollback.level3');
    assert.equal(level3.max_autonomy_level, 3);
    assert.equal(level2.input_snapshot_hash, evaluatePolicy(
      rollback,
      passed,
      'v1-level2-default',
      ARMED,
      SNAPSHOT,
    ).input_snapshot_hash);
    assert.match(level3.policy_pack_version, /^[a-f0-9]{64}$/);
    assert.notEqual(level2.policy_pack_version, level3.policy_pack_version);
  });

  test('scale_out(1) on sha_418 stays under the ceiling', async () => {
    const small = candidate({
      ...scaleOut,
      candidate_id: 'cand-scale-1',
      parameters: { replicas: 1 },
      proposal_hash: 'ab'.repeat(32),
    });
    const [result] = await new Gate1Validator().validateAll(
      [rank(small, 1)],
      fixtureGraph(SNAPSHOT),
      SNAPSHOT,
    );
    assert.ok(result);
    assert.equal(result.gate1_status, 'GATE_PASSED');
    assert.equal(result.projected_db_connections, 120);
    assert.match(result.detail, /1 \* 80 \+ 40 = 120 <= 200/);
  });

  test('preset B stateful and IAM diff passes syntax and leaves gate2/gate3 not_run_poc', async () => {
    const [result] = await new Gate1Validator().validateAll(
      [rank(presetB, 1)],
      fixtureGraph(SNAPSHOT),
      SNAPSHOT,
    );
    assert.ok(result);
    assert.equal(result.gate1_status, 'GATE_PASSED');
    assert.equal(result.gate1_syntax_status, 'passed');
    assert.equal(result.syntax_valid, true);
    assert.equal(result.projected_db_connections, null);
    assert.equal(result.connection_ceiling, null);
    assert.equal(result.violated_constraint_id, null);
    assert.equal(result.gate2_ephemeral_status, 'not_run_poc');
    assert.equal(result.gate3_canary_status, 'not_run_poc');
    for (const pack of PACKS) {
      const decision = evaluatePolicy(presetB, result, pack, ARMED, SNAPSHOT);
      assert.equal(decision.decision, 'require_human');
      assert.equal(decision.reason_code, 'FOREVER_HUMAN_REQUIRE_HUMAN');
      assert.equal(decision.rule_id, 'permanent_human.irreversible_or_iam');
      assert.equal(decision.max_autonomy_level, 2);
    }
  });
});

describe('policy', () => {
  test('forever-human classes stay require_human under both packs', () => {
    for (const action of FOREVER_HUMAN_ACTION_CLASSES) {
      for (const pack of PACKS) {
        const item = candidate({
          candidate_id: `cand-${action}`,
          action_classes: [action],
          target_node_id: 'svc:orders-db',
          proposal_hash: HASH_PRESET_B,
          predeclared_undo_command: 'cannot-undo',
        });
        const decision = evaluatePolicy(item, passedValidation(item), pack, ARMED, SNAPSHOT);
        assert.equal(decision.decision, 'require_human', action);
        assert.equal(decision.reason_code, 'FOREVER_HUMAN_REQUIRE_HUMAN');
        assert.equal(decision.rule_id, 'permanent_human.irreversible_or_iam');
        assert.equal(decision.max_autonomy_level, 2);
        assert.equal(decision.policy_pack_id, pack);
      }
    }
  });

  test('level 3 allows only rollback_stateless_deploy and toggle_feature_flag', () => {
    const toggle = candidate({
      candidate_id: 'cand-toggle',
      action_classes: ['toggle_feature_flag'],
      target_node_id: 'svc:checkout-service',
      proposal_hash: HASH_TOGGLE,
      predeclared_undo_command: 'disable flag checkout_pool_fix',
    });
    const allowed = evaluatePolicy(
      toggle,
      passedValidation(toggle),
      'v2-level3-reversible',
      ARMED,
      SNAPSHOT,
    );
    assert.equal(allowed.decision, 'allow');
    assert.equal(allowed.reason_code, 'REVERSIBLE_LEVEL3_ALLOW');
    assert.equal(allowed.rule_id, 'reversible.toggle_feature_flag.level3');

    const gated = evaluatePolicy(
      toggle,
      passedValidation(toggle),
      'v1-level2-default',
      ARMED,
      SNAPSHOT,
    );
    assert.equal(gated.decision, 'require_human');
    assert.equal(gated.reason_code, 'REVERSIBLE_LEVEL2_REQUIRE_HUMAN');

    const scale = evaluatePolicy(
      scaleOut,
      passedValidation(scaleOut),
      'v2-level3-reversible',
      ARMED,
      SNAPSHOT,
    );
    assert.equal(scale.decision, 'require_human');
    assert.equal(scale.reason_code, 'REVERSIBLE_LEVEL2_REQUIRE_HUMAN');
    assert.equal(scale.rule_id, 'reversible.scale_out.level3_capped');
    assert.equal(scale.max_autonomy_level, 2);
  });

  test('tripped kill switch denies before pack or action class', () => {
    const decision = evaluatePolicy(rollback, passedValidation(rollback), 'v2-level3-reversible', {
      ...ARMED,
      status: 'TRIPPED',
      red_button_generation: 4,
    }, SNAPSHOT);
    assert.equal(decision.decision, 'deny');
    assert.equal(decision.reason_code, 'KILL_SWITCH_TRIPPED');
    assert.equal(decision.rule_id, 'kill_switch.tripped');
  });

  test('reversible actions without an undo command are denied', () => {
    const item = candidate({
      ...rollback,
      candidate_id: 'cand-no-undo',
      predeclared_undo_command: '   ',
    });
    const decision = evaluatePolicy(
      item,
      passedValidation(item),
      'v2-level3-reversible',
      ARMED,
      SNAPSHOT,
    );
    assert.equal(decision.decision, 'deny');
    assert.equal(decision.reason_code, 'MISSING_UNDO_COMMAND');
    assert.equal(decision.rule_id, 'reversible.missing_undo');
  });

  test('an unrecognized class blocks level 3 allow', () => {
    const item = candidate({
      ...rollback,
      candidate_id: 'cand-unknown',
    });
    const validation = passedValidation(item);
    (item.action_classes as string[]).push('drop_database');
    const decision = evaluatePolicy(item, validation, 'v2-level3-reversible', ARMED, SNAPSHOT);
    assert.equal(decision.decision, 'require_human');
    assert.equal(decision.reason_code, 'UNKNOWN_ACTION_CLASS');
    assert.equal(decision.rule_id, 'permanent_human.unknown_class');
    assert.deepEqual(decision.action_classes, ['rollback_stateless_deploy']);
  });
});

describe('runtime state and actuation', () => {
  test('proposalHash mismatch does not actuate', async () => {
    await withStore(async (store) => {
      const direct = await store.runAtomicActuationCheck({
        run_id: 'run-camel',
        proposalHash: HASH_OTHER,
        expectedGeneration: 0,
        contextSnapshotHash: SNAPSHOT,
      });
      assert.equal(direct.outcome, 'PROPOSAL_HASH_MISMATCH');

      await store.bindRunProposal({
        run_id: 'run-mismatch',
        proposal_hash: HASH_ROLLBACK,
        context_snapshot_hash: SNAPSHOT,
      });
      const runner = new SimulatedEffectRunner(store);
      const result = await runner.run({
        run_id: 'run-mismatch',
        candidate: rollback,
        expected_red_button_generation: 0,
        context_snapshot_hash: SNAPSHOT,
        proposal_hash: HASH_OTHER,
      });
      assert.equal(result.check.outcome, 'PROPOSAL_HASH_MISMATCH');
      assert.equal(result.events.length, 0);
      const stored = await store.listIncidentEvents('run-mismatch');
      assert.equal(stored.some((event) => event.event === 'actuation_simulated'), false);
      assert.equal(stored.some((event) => event.event === 'symptom_checked'), false);
    });
  });

  test('kill switch TOCTOU stops actuation and keeps cluster_mutations at 0', async () => {
    await withStore(async (store) => {
      await store.bindRunProposal({
        run_id: 'run-kill',
        proposal_hash: HASH_ROLLBACK,
        context_snapshot_hash: SNAPSHOT,
      });
      const tripped = await store.tripRedButton({
        actor: 'cto',
        reason: 'preset-c',
        run_id: 'run-kill',
      });
      assert.equal(tripped.status, 'TRIPPED');
      assert.equal(tripped.red_button_generation, 1);
      const runner = new SimulatedEffectRunner(store);
      const stale = await runner.run({
        run_id: 'run-kill',
        candidate: rollback,
        expected_red_button_generation: 0,
        context_snapshot_hash: SNAPSHOT,
        proposal_hash: HASH_ROLLBACK,
        seq: 10,
      });
      assert.equal(stale.check.outcome, 'STOPPED_KILL_SWITCH');
      assert.equal(stale.events.length, 0);
      const current = await runner.run({
        run_id: 'run-kill',
        candidate: rollback,
        expected_red_button_generation: tripped.red_button_generation,
        context_snapshot_hash: SNAPSHOT,
        proposal_hash: HASH_ROLLBACK,
        seq: 12,
      });
      assert.equal(current.check.outcome, 'STOPPED_KILL_SWITCH');
      assert.equal(current.check.red_button_generation, 1);
      const stored = await store.listIncidentEvents('run-kill');
      assert.equal(stored.some((event) => event.event === 'actuation_simulated'), false);
      assert.equal(stored.some((event) => event.event === 'symptom_checked'), false);
      assert.equal(stored.some((event) => event.event === 'control_red_button'), true);
    });
  });

  test('clean check writes simulated actuation and one fixture symptom check', async () => {
    await withStore(async (store) => {
      await store.bindRunProposal({
        run_id: 'run-clean',
        proposal_hash: HASH_ROLLBACK,
        context_snapshot_hash: SNAPSHOT,
      });
      const runner = new SimulatedEffectRunner(store);
      const result = await runner.run({
        run_id: 'run-clean',
        candidate: rollback,
        expected_red_button_generation: 0,
        context_snapshot_hash: SNAPSHOT,
        proposal_hash: HASH_ROLLBACK,
      });
      assert.equal(result.check.outcome, 'clean');
      assert.equal(result.events.length, 2);
      const actuation = result.events[0];
      const symptom = result.events[1];
      assert.ok(actuation && actuation.event === 'actuation_simulated');
      assert.equal(actuation.dispatched, false);
      assert.equal(actuation.cluster_mutations, 0);
      assert.equal(actuation.proposal_hash, HASH_ROLLBACK);
      assert.ok(symptom && symptom.event === 'symptom_checked');
      assert.equal(symptom.mode, 'fixture');
      assert.equal(symptom.max_attempts, 1);
      assert.equal(symptom.symptom_metric, rollback.symptom_metric);
      assert.equal(symptom.cleared, true);
      const stored = await store.listIncidentEvents('run-clean');
      assert.equal(stored.length, 2);
      assert.equal(stored[0]?.event, 'actuation_simulated');
      assert.equal(stored[1]?.event, 'symptom_checked');
    });
  });

  test('stale context snapshot does not actuate', async () => {
    await withStore(async (store) => {
      await store.bindRunProposal({
        run_id: 'run-stale',
        proposal_hash: HASH_ROLLBACK,
        context_snapshot_hash: SNAPSHOT,
      });
      const runner = new SimulatedEffectRunner(store);
      const result = await runner.run({
        run_id: 'run-stale',
        candidate: rollback,
        expected_red_button_generation: 0,
        context_snapshot_hash: HASH_OTHER,
        proposal_hash: HASH_ROLLBACK,
      });
      assert.equal(result.check.outcome, 'STOPPED_KILL_SWITCH');
      assert.equal(result.events.length, 0);
      assert.equal((await store.listIncidentEvents('run-stale')).length, 0);
    });
  });

  test('kill-switch generation survives a new store instance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sre-cp-'));
    const sqlitePath = join(dir, 'runtime_state.sqlite');
    try {
      const first = openRuntimeStateStore({ driver: 'sqlite', sqlitePath });
      const tripped = await first.tripRedButton({
        actor: 'cto',
        reason: 'drill',
        run_id: null,
      });
      assert.equal(tripped.red_button_generation, 1);
      assert.equal(tripped.status, 'TRIPPED');
      await first.close();
      const second = openRuntimeStateStore({ driver: 'sqlite', sqlitePath });
      const again = await second.getRedButtonState();
      assert.equal(again.red_button_generation, 1);
      assert.equal(again.status, 'TRIPPED');
      assert.equal(again.actor, 'cto');
      assert.equal(again.reason, 'drill');
      const reset = await second.resetRedButton({
        actor: 'cto',
        reason: 'clear',
        run_id: null,
      });
      assert.equal(reset.status, 'ARMED');
      assert.equal(reset.red_button_generation, 2);
      await second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reconcile marks running threads failed and keeps messages and kv', async () => {
    await withStore(async (store) => {
      await store.upsertThread({ thread_id: 'live', run_id: 'run-thread', status: 'running' });
      await store.upsertThread({ thread_id: 'parked', run_id: 'run-thread', status: 'parked' });
      await store.appendMessage({
        message_id: 'm1',
        thread_id: 'live',
        run_id: 'run-thread',
        role: 'user',
        body: 'investigate',
      });
      await store.setKv('live', 'phase', 'STAGE_5_POLICY_EVAL', 'run-thread');
      assert.equal(await store.reconcileExecutionLost(), 1);
      assert.equal((await store.getThread('live'))?.status, 'failed');
      assert.equal((await store.getThread('parked'))?.status, 'parked');
      assert.equal((await store.listMessages('live'))[0]?.body, 'investigate');
      assert.equal(await store.getKv('live', 'phase'), 'STAGE_5_POLICY_EVAL');
    });
  });

  test('websocket tickets are single-use and expire after 60s', async () => {
    await withStore(async (store, clock) => {
      const issued = await store.issueWebsocketTicket({ run_id: 'run-ticket', thread_id: 'thread-1' });
      assert.equal(Date.parse(issued.expires_at) - clock.ms, WEBSOCKET_TICKET_TTL_MS);
      assert.deepEqual(await store.redeemWebsocketTicket(issued.ticket), {
        ok: true,
        run_id: 'run-ticket',
        thread_id: 'thread-1',
      });
      assert.deepEqual(await store.redeemWebsocketTicket(issued.ticket), {
        ok: false,
        reason: 'used',
      });
      const later = await store.issueWebsocketTicket({ run_id: 'run-ticket', thread_id: 'thread-1' });
      clock.ms += WEBSOCKET_TICKET_TTL_MS;
      assert.deepEqual(await store.redeemWebsocketTicket(later.ticket), {
        ok: false,
        reason: 'expired',
      });
      assert.deepEqual(await store.redeemWebsocketTicket('missing-ticket'), {
        ok: false,
        reason: 'missing',
      });
    });
  });

  test('retains the 50 newest runs', async () => {
    await withStore(async (store) => {
      await store.upsertThread({ thread_id: 't0', run_id: 'run-0', status: 'running' });
      for (let index = 1; index <= 50; index += 1) {
        await store.ensureRun(`run-${index}`);
      }
      const ids = await store.listRunIds();
      assert.equal(ids.length, 50);
      assert.equal(ids.includes('run-0'), false);
      assert.equal(ids.includes('run-50'), true);
      assert.equal(await store.getThread('t0'), null);
    });
  });

  test('simulated runner does not expose a compensation undo', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/control-plane/simulatedEffectRunner.ts', import.meta.url)),
      'utf8',
    );
    assert.equal(source.includes('runCompensationUndo'), false);
    assert.equal(Object.hasOwn(effectModule, 'runCompensationUndo'), false);
    assert.equal(Object.hasOwn(SimulatedEffectRunner.prototype, 'runCompensationUndo'), false);
  });
});
