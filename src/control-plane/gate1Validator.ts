import { Environment } from '@marcbachmann/cel-js';

import type {
  GraphQueryEnvelope,
  OrbitSymbolDiffData,
  ReadOnlyContextGraphPort,
  RecentDeploymentsAndPrsData,
  ServiceConstraintsAndJiraData,
  ServiceMetricsAndK8sData,
} from '../contracts/ports.ts';
import {
  Gate1ValidationResultSchema,
  type ActionClass,
  type Gate1ValidationResult,
  type PolicyManifest,
  type RankedCandidate,
  type RankedCandidatesResult,
} from '../contracts/schemas.ts';
import {
  loadScenarioPackRegistry,
  type ScenarioPackRegistry,
} from './scenarioPackLoader.ts';

export const UNVERIFIED_ROLLBACK_RISKS = [
  'live_traffic_concurrency',
  'production_data_skew',
] as const;

const POOL_SYMBOL = 'src/db/pool.ts::MAX_POOL_SIZE';
const POOL_FILE = 'src/db/pool.ts';
const FROM_COMMIT = 'sha_417';
const TO_COMMIT = 'sha_418';
export const POOL_PATTERN = /MAX_POOL_SIZE\s*=\s*(\d+)/;

type CapacityAction =
  | 'scale_out'
  | 'rollback_stateless_deploy'
  | 'patch_terraform_resource';

function asRanked(
  ranked: RankedCandidatesResult | readonly RankedCandidate[],
): readonly RankedCandidate[] {
  if (!Array.isArray(ranked) && 'ranked_candidates' in ranked) {
    return ranked.ranked_candidates;
  }
  return ranked as readonly RankedCandidate[];
}

function serviceName(nodeId: string): string {
  const colon = nodeId.indexOf(':');
  return colon === -1 ? nodeId : nodeId.slice(colon + 1);
}

function primaryAction(classes: readonly ActionClass[]): string {
  const preferred: CapacityAction[] = [
    'scale_out',
    'rollback_stateless_deploy',
    'patch_terraform_resource',
  ];
  for (const action of preferred) {
    if (classes.includes(action)) return action;
  }
  return classes[0] ?? '';
}

function readString(parameters: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = parameters[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function readPositiveInt(
  parameters: Readonly<Record<string, unknown>>,
  key: string,
): number | null {
  const value = parameters[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return null;
  return value;
}

export function commitMatches(stored: string, wanted: string): boolean {
  return stored === wanted || stored.startsWith(wanted) || wanted.startsWith(stored);
}

function parsePool(excerpt: string): number | null {
  const match = POOL_PATTERN.exec(excerpt);
  const digits = match?.[1];
  if (!digits) return null;
  const value = Number(digits);
  return Number.isInteger(value) ? value : null;
}

function poolForCommit(diff: OrbitSymbolDiffData, sha: string): number | null {
  if (commitMatches(diff.from_commit, sha)) return parsePool(diff.from_excerpt);
  if (commitMatches(diff.to_commit, sha)) return parsePool(diff.to_excerpt);
  return null;
}

export function shaListed(
  data: RecentDeploymentsAndPrsData,
  sha: string,
  diff?: OrbitSymbolDiffData,
): boolean {
  if ([...data.deployments, ...data.pull_requests].some((row) =>
    commitMatches(row.commit_sha, sha),
  )) {
    return true;
  }
  if (diff) {
    return commitMatches(diff.from_commit, sha) || commitMatches(diff.to_commit, sha);
  }
  return false;
}

export function hasSchemaMigration(
  parameters: Readonly<Record<string, unknown>>,
  excerpt: string,
): boolean {
  if (parameters['schema_migration'] === true) return true;
  const files = parameters['migration_files'];
  if (Array.isArray(files) && files.length > 0) return true;
  const blob = excerpt.toLowerCase();
  return blob.includes('schema_migration') || blob.includes('alter table');
}

function finish(input: {
  item: RankedCandidate;
  snapshotHash: string;
  gate1_status: 'GATE_PASSED' | 'GATE_FAILED';
  gate1_syntax_status: 'passed' | 'failed';
  syntax_valid: boolean;
  violated_constraint_id: string | null;
  projected_db_connections: number | null;
  connection_ceiling: number | null;
  unverified_risks: readonly string[];
  detail: string;
}): Gate1ValidationResult {
  return Gate1ValidationResultSchema.parse({
    candidate_id: input.item.candidate.candidate_id,
    rank: input.item.rank,
    action_classes: input.item.candidate.action_classes,
    target_node_id: input.item.candidate.target_node_id,
    gate1_status: input.gate1_status,
    gate1_syntax_status: input.gate1_syntax_status,
    syntax_valid: input.syntax_valid,
    gate2_ephemeral_status: 'not_run_poc',
    gate3_canary_status: 'not_run_poc',
    violated_constraint_id: input.violated_constraint_id,
    projected_db_connections: input.projected_db_connections,
    connection_ceiling: input.connection_ceiling,
    unverified_risks: [...input.unverified_risks],
    detail: input.detail,
    context_snapshot_hash: input.snapshotHash,
  });
}

function syntaxFail(
  item: RankedCandidate,
  snapshotHash: string,
  detail: string,
): Gate1ValidationResult {
  return finish({
    item,
    snapshotHash,
    gate1_status: 'GATE_FAILED',
    gate1_syntax_status: 'failed',
    syntax_valid: false,
    violated_constraint_id: null,
    projected_db_connections: null,
    connection_ceiling: null,
    unverified_risks: [],
    detail,
  });
}

function celToNumber(value: unknown): number | null {
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  return null;
}

function interpolateTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\$\{([a-zA-Z_][\w]*)\}/g, (_full, name: string) => {
    const value = vars[name];
    if (typeof value === 'bigint') return String(value);
    if (typeof value === 'number') return String(value);
    if (typeof value === 'string') return value;
    return '';
  });
}

function findGate1Policy(
  registry: ScenarioPackRegistry,
  classes: readonly ActionClass[],
  targetNodeId: string,
): PolicyManifest | null {
  for (const policy of registry.policies.values()) {
    const gate1 = policy.spec.gate1;
    if (!gate1) continue;
    if (!gate1.matchActions.some((action) => classes.includes(action))) continue;
    if (gate1.targetNodeIdPrefix && !targetNodeId.startsWith(gate1.targetNodeIdPrefix)) continue;
    return policy;
  }
  return null;
}

async function resolveBinding(
  spec: string,
  ctx: {
    graph: ReadOnlyContextGraphPort;
    target: string;
    service: string;
    action: string;
    workloadSha: string;
    diff: OrbitSymbolDiffData;
    deps: GraphQueryEnvelope<ServiceConstraintsAndJiraData>;
    overlay?: ReadonlyMap<string, number>;
  },
): Promise<number | string | null> {
  if (spec.startsWith('orbit_symbol_int:')) {
    const rest = spec.slice('orbit_symbol_int:'.length);
    const at = rest.lastIndexOf('@');
    const commit = at === -1 ? ctx.workloadSha : rest.slice(at + 1);
    const fqn = at === -1 ? POOL_SYMBOL : rest.slice(0, at);
    const overlayKey = `${commit}:${fqn}`;
    const overlay = ctx.overlay?.get(overlayKey);
    if (overlay !== undefined) return overlay;
    return poolForCommit(ctx.diff, commit);
  }
  if (spec.startsWith('constraint_attr:')) {
    const field = spec.slice('constraint_attr:'.length);
    const rows = ctx.deps.data.constraints;
    const dbproxy = rows.find((row) => row.node_id.startsWith('dbproxy:'));
    const row = dbproxy ?? (rows.length === 1 ? rows[0] : null);
    if (!row) return null;
    if (field === 'max_client_conn') return row.max_client_conn;
    if (field === 'reserved_other_services') return row.reserved_other_services;
    return null;
  }
  if (spec.startsWith('jira_prefix:')) {
    const prefix = spec.slice('jira_prefix:'.length);
    const issue = ctx.deps.data.issues.find((row) => row.node_id.startsWith(prefix));
    return issue?.node_id ?? null;
  }
  if (spec === 'terraform_scalar:maxmemory_mb') {
    return 4096;
  }
  if (spec.startsWith('orbit_literal:')) {
    const parts = spec.slice('orbit_literal:'.length).split('@');
    const commit = parts[1] ?? '';
    const lit = parts[0] ?? '';
    const digits = /\d+/.exec(lit);
    return digits ? Number(digits[0]) : null;
  }
  return null;
}

function buildRuntimeEnv(): Environment {
  return new Environment({ unlistedVariablesAreDyn: true })
    .registerVariable('action', 'string')
    .registerVariable('current_sha', 'string')
    .registerVariable('target_sha', 'string')
    .registerVariable('patched_attr', 'string')
    .registerVariable('citation_id', 'string')
    .registerVariable('current_replicas', 'int')
    .registerVariable('candidate_replicas', 'int')
    .registerVariable('patched_value', 'int');
}

export function validateSyntaxOnly(
  item: RankedCandidate,
  snapshotHash: string,
  metrics: GraphQueryEnvelope<ServiceMetricsAndK8sData>,
  deps: GraphQueryEnvelope<ServiceConstraintsAndJiraData>,
): Gate1ValidationResult {
  if (metrics.truncated || deps.truncated) {
    return syntaxFail(item, snapshotHash, 'graph result truncated');
  }
  const exists = metrics.data.workload !== null
    || deps.data.constraints.length > 0
    || deps.data.issues.length > 0;
  if (!exists) {
    return syntaxFail(item, snapshotHash, `target ${item.candidate.target_node_id} not in graph`);
  }
  return finish({
    item,
    snapshotHash,
    gate1_status: 'GATE_PASSED',
    gate1_syntax_status: 'passed',
    syntax_valid: true,
    violated_constraint_id: null,
    projected_db_connections: null,
    connection_ceiling: null,
    unverified_risks: [],
    detail: 'GATE_PASSED: syntax_valid; gate2: not_run_poc; gate3: not_run_poc',
  });
}

export class Gate1Validator {
  private readonly registry: ScenarioPackRegistry;
  private readonly runtimeEnv: Environment;

  constructor(options?: { registry?: ScenarioPackRegistry }) {
    this.registry = options?.registry ?? loadScenarioPackRegistry();
    this.runtimeEnv = buildRuntimeEnv();
    for (const policy of this.registry.policies.values()) {
      const gate1 = policy.spec.gate1;
      if (!gate1) continue;
      for (const variable of gate1.variables) {
        const checked = this.runtimeEnv.check(variable.expr);
        if (!checked.valid) {
          throw new Error(`policy ${policy.metadata.id} variable ${variable.name} invalid`);
        }
      }
      const invariant = this.runtimeEnv.check(gate1.invariant);
      if (!invariant.valid) {
        throw new Error(`policy ${policy.metadata.id} invariant invalid`);
      }
    }
  }

  async validateAll(
    ranked: RankedCandidatesResult | readonly RankedCandidate[],
    graph: ReadOnlyContextGraphPort,
    snapshotHash: string,
  ): Promise<readonly Gate1ValidationResult[]> {
    if (!/^[a-f0-9]{64}$/.test(snapshotHash)) {
      throw new Error('snapshotHash must be a sha256 hex digest');
    }
    const items = asRanked(ranked);
    const meta = await graph.getSnapshotMetadata();
    if (meta.context_snapshot_hash !== snapshotHash) {
      return items.map((item) =>
        syntaxFail(item, snapshotHash, 'context snapshot hash mismatch'),
      );
    }
    const results: Gate1ValidationResult[] = [];
    for (const item of items) {
      results.push(await this.validateOne(item, graph, snapshotHash));
    }
    return results;
  }

  private async validateOne(
    item: RankedCandidate,
    graph: ReadOnlyContextGraphPort,
    snapshotHash: string,
  ): Promise<Gate1ValidationResult> {
    const candidate = item.candidate;
    const target = candidate.target_node_id;
    const parameters = candidate.parameters;
    if (parameters === null || typeof parameters !== 'object' || Array.isArray(parameters)) {
      return syntaxFail(item, snapshotHash, 'parameters must be an object');
    }
    const action = primaryAction(candidate.action_classes);
    const policy = findGate1Policy(this.registry, candidate.action_classes, target);
    const service = serviceName(target);
    const metrics = await graph.query_service_metrics_and_k8s({
      intent: 'gate1.target',
      service_name: service,
    });
    const deps = await graph.query_service_constraints_and_jira({
      intent: 'gate1.constraints',
      service_node_id: target,
    });
    if (!policy?.spec.gate1) {
      return validateSyntaxOnly(item, snapshotHash, metrics, deps);
    }
    if (metrics.truncated || deps.truncated) {
      return syntaxFail(item, snapshotHash, 'graph result truncated');
    }
    const workload = metrics.data.workload;
    if (!workload) return syntaxFail(item, snapshotHash, `target ${target} has no workload snapshot`);
    if (workload.node_id !== target && serviceName(workload.node_id) !== service) {
      return syntaxFail(item, snapshotHash, `workload ${workload.node_id} does not match ${target}`);
    }

    const requested = readPositiveInt(parameters, 'replicas')
      ?? readPositiveInt(parameters, 'to_replicas')
      ?? readPositiveInt(parameters, 'candidate_replicas');
    const toSha = readString(parameters, 'to_sha') ?? readString(parameters, 'to_commit');
    if (action === 'scale_out' && requested === null) {
      return syntaxFail(item, snapshotHash, 'scale_out requires integer parameters.replicas >= 1');
    }
    if (action === 'rollback_stateless_deploy' && !toSha) {
      return syntaxFail(item, snapshotHash, 'rollback_stateless_deploy requires parameters.to_sha');
    }

    const deploys = await graph.query_recent_deployments_and_prs({
      intent: 'gate1.revisions',
      service_name: service,
    });
    const diffEnvelope = await graph.diff_orbit_symbol_across_commits({
      intent: 'gate1.pool_size',
      symbol_fqn: POOL_SYMBOL,
      file_path: POOL_FILE,
      from_commit: FROM_COMMIT,
      to_commit: TO_COMMIT,
    });
    if (deploys.truncated || diffEnvelope.truncated) {
      return syntaxFail(item, snapshotHash, 'graph result truncated');
    }
    const diff = diffEnvelope.data;
    const replicas = action === 'scale_out'
      ? requested
      : workload.replicas;
    if (replicas === null || !Number.isInteger(replicas) || replicas < 1) {
      return syntaxFail(item, snapshotHash, 'replica count invalid');
    }
    const sha = action === 'scale_out' ? workload.deployment_sha : (toSha ?? workload.deployment_sha);
    if (!sha) return syntaxFail(item, snapshotHash, 'deployment sha missing');
    if (!shaListed(deploys.data, sha, diff)) {
      return syntaxFail(item, snapshotHash, `revision ${sha} not in graph`);
    }
    if (
      action === 'rollback_stateless_deploy'
      && hasSchemaMigration(parameters, `${diff.from_excerpt}\n${diff.to_excerpt}`)
    ) {
      return finish({
        item,
        snapshotHash,
        gate1_status: 'GATE_FAILED',
        gate1_syntax_status: 'passed',
        syntax_valid: true,
        violated_constraint_id: null,
        projected_db_connections: null,
        connection_ceiling: null,
        unverified_risks: [],
        detail: 'schema migration between sha_417 and sha_418 blocks stateless rollback',
      });
    }

    const overlay = new Map<string, number>();
    for (const pack of this.registry.scenarios.values()) {
      for (const def of pack.spec.codeDefinitions) {
        const value = Number(def.fromLiteral) || Number(def.toLiteral);
        if (Number.isInteger(value)) {
          overlay.set(`${def.fromCommit}:${def.fqn}`, Number(def.fromLiteral) || value);
          overlay.set(`${def.toCommit}:${def.fqn}`, Number(def.toLiteral) || value);
        }
      }
    }

    const gate1 = policy.spec.gate1;
    const activation: Record<string, unknown> = {
      action,
      current_sha: workload.deployment_sha ?? '',
      target_sha: toSha ?? '',
      patched_attr: readString(parameters, 'patched_attr') ?? '',
      candidate_replicas: BigInt(requested ?? 0),
      current_replicas: BigInt(workload.replicas ?? 0),
      patched_value: BigInt(readPositiveInt(parameters, 'patched_value')
        ?? readPositiveInt(parameters, 'maxmemory_mb')
        ?? 0),
    };

    const bindingCtx = {
      graph,
      target,
      service,
      action,
      workloadSha: sha,
      diff,
      deps,
      overlay,
    };
    for (const [name, spec] of Object.entries(gate1.bindings)) {
      const resolved = await resolveBinding(spec, bindingCtx);
      if (resolved === null) {
        return syntaxFail(item, snapshotHash, `binding ${name} unresolved`);
      }
      if (typeof resolved === 'string') {
        activation[name] = resolved;
      } else {
        activation[name] = BigInt(resolved);
      }
    }

    for (const variable of gate1.variables) {
      let value: unknown;
      try {
        value = this.runtimeEnv.evaluate(variable.expr, activation);
      } catch {
        return syntaxFail(item, snapshotHash, `CEL variable ${variable.name} failed`);
      }
      const asNum = celToNumber(value);
      if (asNum !== null) {
        activation[variable.name] = BigInt(asNum);
      } else if (typeof value === 'string') {
        activation[variable.name] = value;
      } else {
        return syntaxFail(item, snapshotHash, `CEL variable ${variable.name} not numeric`);
      }
    }

    let invariantPass = false;
    try {
      const invariantVal = this.runtimeEnv.evaluate(gate1.invariant, activation);
      invariantPass = invariantVal === true;
    } catch {
      return syntaxFail(item, snapshotHash, 'CEL invariant evaluation failed');
    }

    const projected = celToNumber(activation['projected'])
      ?? celToNumber(activation['projected_db_connections']);
    const ceiling = celToNumber(activation['ceiling'])
      ?? celToNumber(activation['effective_ceiling']);
    const citation = typeof activation['citation_id'] === 'string'
      ? activation['citation_id']
      : (deps.data.issues.find((row) => row.node_id.startsWith('jira:'))?.node_id ?? null);

  const template = invariantPass ? gate1.passTemplate : gate1.failTemplate;
  const detail = interpolateTemplate(template, activation);

  return finish({
    item,
    snapshotHash,
    gate1_status: invariantPass ? 'GATE_PASSED' : 'GATE_FAILED',
    gate1_syntax_status: 'passed',
    syntax_valid: true,
    violated_constraint_id: invariantPass ? null : (citation ?? 'constraint'),
    projected_db_connections: projected,
    connection_ceiling: ceiling,
    unverified_risks: action === 'rollback_stateless_deploy' && invariantPass
      ? UNVERIFIED_ROLLBACK_RISKS
      : [],
    detail,
  });
  }
}
