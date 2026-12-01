import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, bundleWorkflowCode } from '@temporalio/worker';

import type { GraphQueryEnvelope, ReadOnlyContextGraphPort } from '../src/contracts/ports.ts';
import {
  CandidateProposalSchema,
  type CandidateProposal,
  type RankedCandidate,
} from '../src/contracts/schemas.ts';
import type { PolicyManifest } from '../src/contracts/schemas.ts';
import {
  Gate1Validator,
  HclEditPatcher,
  WebhookCleanser,
  parseQuantityMi,
  createControlPlane,
  openRuntimeStateStore,
} from '../src/control-plane/index.ts';
import { createHttpWsServer } from '../src/runtime/httpWsServer.ts';
import { remediationSagaWorkflow } from '../src/workflows/remediationSagaWorkflow.ts';
import type { SagaActivities } from '../src/workflows/remediationSagaWorkflow.ts';

const ROOT = join(import.meta.dirname, '..');
const SNAPSHOT = 'a1'.repeat(32);
const BEARER = 'declarative-test-bearer';

function envelope<T>(data: T, rowCount: number): GraphQueryEnvelope<T> {
  return { data, truncated: false, graph_query_ms: 1, row_count: rowCount };
}

function fixtureGraph(snapshot: string): ReadOnlyContextGraphPort {
  return {
    query_otel_error_spans() {
      return Promise.reject(new Error('unused'));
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
      return Promise.resolve(envelope({ deployments: [], pull_requests: [] }, 0));
    },
    query_ci_pipeline_run() {
      return Promise.reject(new Error('unused'));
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
      return Promise.reject(new Error('unused'));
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

const scaleOut = CandidateProposalSchema.parse({
  candidate_id: 'cand-scale-6',
  action_classes: ['scale_out'],
  proposal_hash: 'b2'.repeat(32),
  target_node_id: 'svc:checkout-service',
  proposing_specialist: 'telemetry_k8s',
  parameters: { replicas: 6 },
  cited_node_ids: ['svc:checkout-service'],
  cited_commits: ['sha_418'],
  evidence_trace_ids: ['trace-1'],
  predeclared_undo_command: 'kubectl scale deployment/checkout-service --replicas=3',
  symptom_metric: 'pgbouncer.active_clients',
});

const rollback = CandidateProposalSchema.parse({
  candidate_id: 'cand-rollback',
  action_classes: ['rollback_stateless_deploy'],
  proposal_hash: 'c3'.repeat(32),
  target_node_id: 'svc:checkout-service',
  proposing_specialist: 'change_ast',
  parameters: { to_sha: 'sha_417' },
  cited_node_ids: ['svc:checkout-service'],
  cited_commits: ['sha_417', 'sha_418'],
  evidence_trace_ids: ['diff-pool'],
  predeclared_undo_command: 'kubectl rollout undo deployment/checkout-service',
  symptom_metric: 'pgbouncer.active_clients',
});

function rank(item: CandidateProposal, rankNo: number): RankedCandidate {
  return {
    rank: rankNo,
    root_cause_fit: 0.8,
    probability_source: 'structured_rubric',
    logprobs_available: false,
    candidate: item,
  };
}

describe('declarative canvas and saga', () => {
  test('preset A gate1 detail strings and policy citation', async () => {
    const preset = readFileSync(join(ROOT, 'scenarios/preset-a-pgbouncer.yaml'), 'utf8');
    assert.match(preset, /jira:PLAT-1092/);

    const results = await new Gate1Validator().validateAll({
      execution_mode: 'small',
      synthesis_model: 'vertex_mistral_small_us',
      ranked_candidates: [rank(scaleOut, 1), rank(rollback, 2)],
    }, fixtureGraph(SNAPSHOT), SNAPSHOT);

    assert.match(results[0]?.detail ?? '', /6 \* 80 \+ 40 = 520 > 200/);
    assert.match(results[0]?.detail ?? '', /jira:PLAT-1092/);
    assert.match(results[1]?.detail ?? '', /3 \* 40 \+ 40 = 160 <= 200/);

    const small = CandidateProposalSchema.parse({
      ...scaleOut,
      candidate_id: 'cand-scale-1',
      parameters: { replicas: 1 },
      proposal_hash: 'd4'.repeat(32),
    });
    const [oneReplica] = await new Gate1Validator().validateAll(
      [rank(small, 1)],
      fixtureGraph(SNAPSHOT),
      SNAPSHOT,
    );
    assert.match(oneReplica?.detail ?? '', /1 \* 80 \+ 40 = 120 <= 200/);
  });

  test('inspect_linked_code_and_iac scoped to change_ast and redis_tf only', () => {
    const prompts = readFileSync(join(ROOT, 'src/agent-pkg/prompts/specialistPrompts.ts'), 'utf8');
    const redisPacked = readFileSync(
      join(ROOT, 'agents/packed/standardagent-redis-tf/index.ts'),
      'utf8',
    );
    const telemetryBlock = /const telemetryTools = \[[\s\S]*?\] as const;/.exec(prompts)?.[0] ?? '';
    const changeBlock = /const changeTools = \[[\s\S]*?\] as const;/.exec(prompts)?.[0] ?? '';
    assert.match(changeBlock, /inspect_linked_code_and_iac/);
    assert.doesNotMatch(telemetryBlock, /inspect_linked_code_and_iac/);
    assert.match(redisPacked, /inspect_linked_code_and_iac/);
  });

  test('stored ops.causal_paths slices avoid GRAPH_TABLE and ANY SHORTEST', () => {
    const repoSource = readFileSync(
      join(ROOT, 'src/graph/duckdbSnapshotGraphRepository.ts'),
      'utf8',
    );
    const sliceStart = repoSource.indexOf('private async loadTopologyFromPath');
    assert.ok(sliceStart >= 0);
    const sliceEnd = repoSource.indexOf('async inspect_linked_code_and_iac', sliceStart);
    const hopSlice = repoSource.slice(sliceStart, sliceEnd);
    assert.match(hopSlice, /FROM ops\.causal_paths/);
    assert.doesNotMatch(hopSlice, /GRAPH_TABLE/);
    assert.doesNotMatch(hopSlice, /ANY SHORTEST/);
    const spanView = /CREATE OR REPLACE VIEW ops\.otel_traces AS[\s\S]*?read_otlp_traces/.exec(repoSource)?.[0] ?? '';
    assert.match(spanView, /CAST\(duration AS DOUBLE\) \/ 1000000\.0 AS duration_ms/);
    assert.match(spanView.replace(/\s+/g, ' '), /duration .* \/ 1000000\.0/);
  });

  test('webhook ingest returns 401 when vendor secret unset', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'sre-decl-webhook-'));
    const store = await openRuntimeStateStore({
      driver: 'sqlite',
      sqlitePath: join(tmpDir, 'runtime.sqlite'),
    });
    const http = createHttpWsServer({
      graph: fixtureGraph(SNAPSHOT),
      controlPlane: createControlPlane({ graph: fixtureGraph(SNAPSHOT), store }),
      store,
      env: { MOCK_VERTEX: '1' },
      token: BEARER,
    });
    await http.listen(0, '127.0.0.1');
    const addr = http.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/webhooks/ingest/gitlab`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 401);
      const body = await res.text();
      assert.match(body, /webhook_secret_unset/);
    } finally {
      await http.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('ParseQuantity maps 4Gi to 4096 Mi and quarantines unknown suffix', async () => {
    assert.equal(parseQuantityMi('4Gi'), 4096);
    const sqlitePath = join(mkdtempSync(join(tmpdir(), 'sre-decl-ingest-')), 'runtime.sqlite');
    await openRuntimeStateStore({ driver: 'sqlite', sqlitePath });
    const policy: PolicyManifest = {
      apiVersion: 'sre.shipyard.io/v1alpha1',
      kind: 'Policy',
      metadata: { id: 'quantity-policy' },
      spec: {
        correlate: {
          temporalWindowSeconds: 60,
          maxGraphHops: 3,
          sourceEventKinds: ['k8s.admission'],
          targetEventKinds: ['workload.updated'],
        },
        ingestMappings: [{
          source: 'k8s-admission',
          eventKind: 'k8s.workload',
          cel: {
            memory_quantity: 'raw.spec.memory',
          },
        }],
      },
    };
    const registry = {
      demoRoot: ROOT,
      scenarios: new Map(),
      policies: new Map([['quantity-policy', policy]]),
      manifestBundleDigest: 'ab'.repeat(32),
      diagnostics: [],
    };
    const cleanser = new WebhookCleanser(registry, sqlitePath);
    const ok = cleanser.ingestEvent({
      source: 'k8s-admission',
      delivery_id: 'del-1',
      body: { spec: { memory: '4Gi' } },
    });
    assert.equal(ok.status, 'staged');
    const bad = cleanser.ingestEvent({
      source: 'k8s-admission',
      delivery_id: 'del-2',
      body: { spec: { memory: '4BadSuffix' } },
    });
    assert.equal(bad.status, 'quarantine');
    assert.equal(bad.reason_code, 'UNIT_SUFFIX_REJECTED');
  });

  test('HCL_EDIT_BIN fixture reads and writes scalar under NODE_TEST_CONTEXT', async () => {
    const tfRel = `infra/.hcl-fixture-${Date.now()}.tf`;
    const tfPath = join(ROOT, tfRel);
    writeFileSync(tfPath, 'maxmemory_mb = 4096\n', 'utf8');
    const previous = process.env.HCL_EDIT_BIN;
    process.env.HCL_EDIT_BIN = join(tmpdir(), 'missing-hcledit');
    const patcher = new HclEditPatcher(ROOT);
    const preview = await patcher.previewAttributePatch({
      file_path: tfRel,
      address: 'maxmemory_mb',
      pre_image_scalar: 4096,
      post_image_scalar: 8192,
      expected_snapshot_hash: SNAPSHOT,
    });
    assert.match(preview.unified_diff, /8192/);
    await patcher.applyAttributePatchToFile({
      run_id: 'run-fixture',
      file_path: tfRel,
      address: 'maxmemory_mb',
      pre_image_scalar: 4096,
      post_image_scalar: 8192,
      expected_snapshot_hash: SNAPSHOT,
    });
    assert.match(readFileSync(tfPath, 'utf8'), /maxmemory_mb = 8192/);
    if (previous === undefined) delete process.env.HCL_EDIT_BIN;
    else process.env.HCL_EDIT_BIN = previous;
    rmSync(tfPath, { force: true });
    rmSync(`${tfPath}.bak.run-fixture`, { force: true });
  });

  test('apply-patch returns 409 RUN_IN_FLIGHT during AWAITING_HUMAN', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'sre-decl-apply-'));
    const store = await openRuntimeStateStore({
      driver: 'sqlite',
      sqlitePath: join(tmpDir, 'runtime.sqlite'),
    });
    const runId = 'run-awaiting-human';
    await store.appendIncidentEvent({
      event: 'stage_changed',
      run_id: runId,
      at: new Date().toISOString(),
      seq: 0,
      from_phase: null,
      to_phase: 'AWAITING_HUMAN',
    });
    const graph = fixtureGraph(SNAPSHOT);
    const http = createHttpWsServer({
      graph,
      controlPlane: createControlPlane({ graph, store }),
      store,
      token: BEARER,
    });
    await http.listen(0, '127.0.0.1');
    const addr = http.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/context-graph/terraform/apply-patch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${BEARER}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          gate1_status: 'GATE_PASSED',
          expected_snapshot_hash: SNAPSHOT,
          file_path: 'infra/redis.tf',
          address: 'maxmemory_mb',
          pre_image_scalar: 4096,
          post_image_scalar: 8192,
          run_id: runId,
        }),
      });
      assert.equal(res.status, 409);
      const body = await res.json() as { error?: string };
      assert.match(JSON.stringify(body), /RUN_IN_FLIGHT/);
    } finally {
      await http.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('remediation saga temporal time-skipping', () => {
  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createTimeSkipping();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  const baseInput = {
    run_id: 'saga-run-1',
    incident_id: 'inc-1',
    candidate_id: 'cand-1',
    proposal_hash: 'ab'.repeat(32),
    policy_hash: 'cd'.repeat(32),
    expected_snapshot_hash: SNAPSHOT,
    expected_red_button_generation: 0,
    patch_spec: {
      file_path: 'infra/redis.tf',
      address: 'maxmemory_mb',
      post_image_scalar: 8192,
    },
    pre_image_scalar: 4096,
    undo_spec: 'restore pre-image',
    canary: {
      service_name: 'cart-service',
      metric_name: 'redis.evicted_keys_per_sec',
      threshold: 10,
    },
  };

  test('reject signal ends at REJECTED_BY_HUMAN', async () => {
    const phases: string[] = [];
    const activities: SagaActivities = {
      async appendPhase(input) {
        phases.push(input.phase);
      },
      async recheckDrift() {
        return { ok: true };
      },
      async applyHcledit() {
        return { applied: true };
      },
      async readCanary() {
        return { post_apply: 1, pass: true };
      },
      async restorePreImage() {},
    };
    const { code } = await bundleWorkflowCode({
      workflowsPath: join(ROOT, 'src/workflows'),
    });
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'sre-remediation-test-reject',
      workflowBundle: { code },
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(remediationSagaWorkflow, {
        taskQueue: 'sre-remediation-test-reject',
        workflowId: `reject-${Date.now()}`,
        args: [baseInput],
      });
      await handle.signal('reject', { actor: 'operator', reason: 'no' });
      await handle.result();
    });
    assert.ok(phases.includes('REJECTED_BY_HUMAN'));
  });

  test('24h timeout ends at HANDOFF_FAILED', async () => {
    const phases: string[] = [];
    const activities: SagaActivities = {
      async appendPhase(input) {
        phases.push(input.phase);
      },
      async recheckDrift() {
        return { ok: true };
      },
      async applyHcledit() {
        return { applied: true };
      },
      async readCanary() {
        return { post_apply: 1, pass: true };
      },
      async restorePreImage() {},
    };
    const { code } = await bundleWorkflowCode({
      workflowsPath: join(ROOT, 'src/workflows'),
    });
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'sre-remediation-test-timeout',
      workflowBundle: { code },
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(remediationSagaWorkflow, {
        taskQueue: 'sre-remediation-test-timeout',
        workflowId: `timeout-${Date.now()}`,
        args: [baseInput],
      });
      await testEnv.sleep('25 hours');
      await handle.result();
    });
    assert.ok(phases.includes('HANDOFF_FAILED'));
  });

  test('canary failure restores pre-image via rename', async () => {
    const tfRel = `infra/.saga-canary-${Date.now()}.tf`;
    const tfPath = join(ROOT, tfRel);
    writeFileSync(tfPath, 'maxmemory_mb = 8192\n', 'utf8');
    let restored = false;
    const activities: SagaActivities = {
      async appendPhase() {},
      async recheckDrift() {
        return { ok: true };
      },
      async applyHcledit() {
        return { applied: true };
      },
      async readCanary() {
        return { post_apply: 99, pass: false };
      },
      async restorePreImage(input) {
        const patcher = new HclEditPatcher(ROOT);
        writeFileSync(`${tfPath}.bak.${input.run_id}`, 'maxmemory_mb = 4096\n', 'utf8');
        patcher.restorePreImageBackup(input.run_id, tfRel);
        restored = true;
      },
    };
    const phases: string[] = [];
    const activitiesWithPhases: SagaActivities = {
      ...activities,
      async appendPhase(input) {
        phases.push(input.phase);
      },
    };
    const { code } = await bundleWorkflowCode({
      workflowsPath: join(ROOT, 'src/workflows'),
    });
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'sre-remediation-test-canary',
      workflowBundle: { code },
      activities: activitiesWithPhases,
    });
    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start(remediationSagaWorkflow, {
        taskQueue: 'sre-remediation-test-canary',
        workflowId: `canary-${Date.now()}`,
        args: [baseInput],
      });
      await handle.signal('approve', { actor: 'operator', approved_at: new Date().toISOString() });
      await handle.result();
    });
    assert.equal(restored, true);
    assert.match(readFileSync(tfPath, 'utf8'), /maxmemory_mb = 4096/);
    assert.ok(phases.includes('SAGA_ROLLED_BACK'));
    rmSync(tfPath, { force: true });
  });
});
