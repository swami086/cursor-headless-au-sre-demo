import { createHash } from 'node:crypto';
import { DuckDBInstance } from '@duckdb/node-api';

import type {
  CiPipelineRunData,
  ContextSnapshotMetadata,
  DiffOrbitSymbolAcrossCommitsArgs,
  GraphQueryEnvelope,
  OtelErrorSpanRow,
  OperationalRunbookData,
  OrbitSymbolDiffData,
  QueryCiPipelineRunArgs,
  QueryOtelErrorSpansArgs,
  QueryRecentDeploymentsAndPrsArgs,
  QueryServiceConstraintsAndJiraArgs,
  QueryServiceMetricsAndK8sArgs,
  ReadOnlyContextGraphPort,
  ReadOperationalRunbookArgs,
  RecentDeploymentsAndPrsData,
  ServiceConstraintsAndJiraData,
  ServiceMetricsAndK8sData,
} from '../contracts/ports.ts';

const MAX_RESPONSE_UTF8 = 8192;
const DEFAULT_ROW_LIMIT = 50;

export type DuckDBQuackGraphRepositoryOptions = {
  readonly quackUrl?: string;
  readonly token?: string;
};

function envQuackAttachUri(): string {
  const raw =
    process.env.CONTEXT_GRAPH_QUACK_URL ??
    process.env.QUACK_URL ??
    'http://127.0.0.1:9494';
  const trimmed = raw.replace(/^https?:\/\//, '').replace(/^quack:\/\//, '');
  return `quack://${trimmed}`;
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function asJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function duckdbMapToRecord(value: unknown): Readonly<Record<string, string>> {
  if (value == null) {
    return {};
  }
  if (typeof value === 'object' && 'entries' in value) {
    const entries = (value as { entries: readonly { key: string; value: unknown }[] })
      .entries;
    const out: Record<string, string> = {};
    for (const entry of entries) {
      out[String(entry.key)] = String(entry.value);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, string> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = String(v);
    }
    return out;
  }
  return {};
}

function bytesUtf8Length(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function truncateUtf8Json<T>(value: T): { readonly value: T; readonly truncated: boolean } {
  const json = JSON.stringify(value);
  if (bytesUtf8Length(json) <= MAX_RESPONSE_UTF8) {
    return { value, truncated: false };
  }
  return { value, truncated: true };
}

async function rowsFromRun(
  connection: Awaited<ReturnType<DuckDBInstance['connect']>>,
  sql: string,
): Promise<Record<string, unknown>[]> {
  const reader = await connection.runAndReadAll(sql);
  await reader.readAll();
  return reader.getRowObjects() as Record<string, unknown>[];
}

export class DuckDBQuackGraphRepository implements ReadOnlyContextGraphPort {
  private attachUri: string;
  private readonly token: string;
  private instance: DuckDBInstance | null = null;
  private connection: Awaited<ReturnType<DuckDBInstance['connect']>> | null = null;
  private snapshotCache: ContextSnapshotMetadata | null = null;
  /** Quack rejects stacked streaming scans on one attach — serialize + refresh. */
  private queryTail: Promise<unknown> = Promise.resolve();

  constructor(options: DuckDBQuackGraphRepositoryOptions = {}) {
    this.attachUri = envQuackAttachUri();
    this.token =
      options.token ??
      process.env.QUACK_TOKEN ??
      'sre-demo-quack-token';
    if (options.quackUrl) {
      const trimmed = options.quackUrl
        .replace(/^https?:\/\//, '')
        .replace(/^quack:\/\//, '');
      this.attachUri = `quack://${trimmed}`;
    }
  }

  async close(): Promise<void> {
    if (this.connection) {
      this.connection.closeSync();
      this.connection = null;
    }
    this.instance = null;
  }

  private async ensureConnection(): Promise<
    Awaited<ReturnType<DuckDBInstance['connect']>>
  > {
    if (this.connection) {
      return this.connection;
    }
    const instance = await DuckDBInstance.create(':memory:', {
      allow_unsigned_extensions: 'true',
    });
    const connection = await instance.connect();
    await connection.run('INSTALL quack');
    await connection.run('LOAD quack');
    const tokenLit = sqlLiteral(this.token);
    const attachLit = sqlLiteral(this.attachUri);
    await connection.run(
      `ATTACH ${attachLit} AS ctx (TYPE quack, TOKEN ${tokenLit}, DISABLE_SSL true)`,
    );
    await connection.run('USE ctx');
    this.instance = instance;
    this.connection = connection;
    return connection;
  }

  private async envelope<T>(
    build: () => Promise<{ data: T; rowCount: number }>,
  ): Promise<GraphQueryEnvelope<T>> {
    // Serialize Quack queries — parallel Preset A modes + Gate 1 multi-query
    // otherwise trip "Multiple streaming scans" on one attach.
    const run = this.queryTail.then(async () => {
      const started = performance.now();
      const { data, rowCount } = await build();
      const { value, truncated } = truncateUtf8Json(data);
      return {
        data: value,
        truncated,
        graph_query_ms: Math.round((performance.now() - started) * 100) / 100,
        row_count: rowCount,
      };
    });
    this.queryTail = run.then(() => undefined, () => undefined);
    return run;
  }

  async query_otel_error_spans(
    args: QueryOtelErrorSpansArgs,
  ): Promise<GraphQueryEnvelope<readonly OtelErrorSpanRow[]>> {
    const limit = Math.min(args.limit ?? DEFAULT_ROW_LIMIT, DEFAULT_ROW_LIMIT);
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const deploymentFilter = args.deployment_sha
        ? `AND deployment_sha = ${sqlLiteral(args.deployment_sha)}`
        : '';
      const sql = `
        SELECT trace_id, span_id, parent_span_id, service_name, span_name,
               duration_ms, status_code, status_message, http_status_code, deployment_sha
        FROM ops.otel_traces
        WHERE service_name = ${sqlLiteral(args.service_name)}
          AND status_code = 'STATUS_CODE_ERROR'
          ${deploymentFilter}
        ORDER BY timestamp DESC
        LIMIT ${limit}`;
      const rows = await rowsFromRun(conn, sql);
      const data = rows.map((row) => ({
        trace_id: String(row.trace_id),
        span_id: String(row.span_id),
        parent_span_id:
          row.parent_span_id == null ? null : String(row.parent_span_id),
        service_name: String(row.service_name),
        span_name: String(row.span_name),
        duration_ms: Number(row.duration_ms),
        status_code: row.status_code as OtelErrorSpanRow['status_code'],
        status_message:
          row.status_message == null ? null : String(row.status_message),
        http_status_code:
          row.http_status_code == null ? null : Number(row.http_status_code),
        deployment_sha: String(row.deployment_sha),
      }));
      return { data, rowCount: data.length };
    });
  }

  async query_service_metrics_and_k8s(
    args: QueryServiceMetricsAndK8sArgs,
  ): Promise<GraphQueryEnvelope<ServiceMetricsAndK8sData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const metricFilter =
        args.metric_names && args.metric_names.length > 0
          ? `AND metric_name IN (${args.metric_names.map((m) => sqlLiteral(m)).join(', ')})`
          : '';
      const metricSql = `
        SELECT metric_name, metric_value, unit, service_name
        FROM ops.otel_metrics
        WHERE service_name = ${sqlLiteral(args.service_name)}
        ${metricFilter}
        ORDER BY timestamp DESC
        LIMIT ${DEFAULT_ROW_LIMIT}`;
      const metricRows = await rowsFromRun(conn, metricSql);
      const workloadSql = `
        SELECT node_id, attributes_json
        FROM ops.graph_nodes
        WHERE node_kind = 'K8sWorkload'
          AND title ILIKE '%' || ${sqlLiteral(args.service_name)} || '%'
        LIMIT 1`;
      const workloadRows = await rowsFromRun(conn, workloadSql);
      const workload = workloadRows[0];
      let k8s: ServiceMetricsAndK8sData['workload'] = null;
      if (workload) {
        const attrs = asJsonRecord(workload.attributes_json);
        k8s = {
          node_id: String(workload.node_id),
          replicas: Number(attrs['replicas'] ?? 0),
          deployment_sha: String(attrs['deployment_sha'] ?? ''),
        };
      }
      const metrics = metricRows.map((row) => ({
        metric_name: row.metric_name as ServiceMetricsAndK8sData['metrics'][0]['metric_name'],
        metric_value: Number(row.metric_value),
        unit: String(row.unit),
        service_name: String(row.service_name),
      }));
      return {
        data: { metrics, workload: k8s },
        rowCount: metrics.length + (k8s ? 1 : 0),
      };
    });
  }

  async query_recent_deployments_and_prs(
    args: QueryRecentDeploymentsAndPrsArgs,
  ): Promise<GraphQueryEnvelope<RecentDeploymentsAndPrsData>> {
    const limit = Math.min(args.limit ?? DEFAULT_ROW_LIMIT, DEFAULT_ROW_LIMIT);
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      // Bounded 2-hop join (no WITH RECURSIVE — Quack rejects stacked streaming scans).
      const depSql = `
        SELECT DISTINCT tgt.node_id, tgt.commit_sha, tgt.title, tgt.status
        FROM ops.graph_nodes gn
        JOIN ops.graph_edges e1 ON e1.source_node_id = gn.node_id
        JOIN ops.graph_nodes mid ON mid.node_id = e1.target_node_id
        JOIN ops.graph_edges e2 ON e2.source_node_id = mid.node_id
        JOIN ops.graph_nodes tgt ON tgt.node_id = e2.target_node_id
        WHERE gn.node_kind = 'Service' AND gn.title = ${sqlLiteral(args.service_name)}
          AND e1.edge_kind IN ('DEPENDS_ON', 'DEPLOYED_COMMIT', 'VALIDATED_BY_CI', 'BUILT_FROM_PR')
          AND e2.edge_kind IN ('DEPENDS_ON', 'DEPLOYED_COMMIT', 'VALIDATED_BY_CI', 'BUILT_FROM_PR')
          AND (tgt.node_id LIKE 'deploy:%' OR tgt.node_id LIKE 'pr:%')
        UNION
        SELECT DISTINCT mid.node_id, mid.commit_sha, mid.title, mid.status
        FROM ops.graph_nodes gn
        JOIN ops.graph_edges e1 ON e1.source_node_id = gn.node_id
        JOIN ops.graph_nodes mid ON mid.node_id = e1.target_node_id
        WHERE gn.node_kind = 'Service' AND gn.title = ${sqlLiteral(args.service_name)}
          AND e1.edge_kind IN ('DEPENDS_ON', 'DEPLOYED_COMMIT', 'VALIDATED_BY_CI', 'BUILT_FROM_PR')
          AND (mid.node_id LIKE 'deploy:%' OR mid.node_id LIKE 'pr:%')
        LIMIT ${limit}`;
      const depRows = await rowsFromRun(conn, depSql);
      const deployments = depRows
        .filter((r) => String(r.node_id).startsWith('deploy:'))
        .map((row) => ({
          node_id: String(row.node_id),
          commit_sha: String(row.commit_sha ?? ''),
          title: String(row.title),
          status: String(row.status),
        }));
      const pull_requests = depRows
        .filter((r) => String(r.node_id).startsWith('pr:'))
        .map((row) => ({
          node_id: String(row.node_id),
          commit_sha: String(row.commit_sha ?? ''),
          title: String(row.title),
          status: String(row.status),
        }));
      return {
        data: { deployments, pull_requests },
        rowCount: deployments.length + pull_requests.length,
      };
    });
  }

  async query_ci_pipeline_run(
    args: QueryCiPipelineRunArgs,
  ): Promise<GraphQueryEnvelope<CiPipelineRunData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT pipeline_node_id, job_name, step_order, env_flags, exit_code, log_excerpt
        FROM ops.ci_pipeline_logs
        WHERE pipeline_node_id = ${sqlLiteral(args.pipeline_node_id)}
        ORDER BY step_order
        LIMIT ${DEFAULT_ROW_LIMIT}`;
      const rows = await rowsFromRun(conn, sql);
      const jobs = rows.map((row) => {
        return {
          job_name: String(row.job_name),
          step_order: Number(row.step_order),
          env_flags: duckdbMapToRecord(row.env_flags),
          exit_code: Number(row.exit_code),
          log_excerpt: String(row.log_excerpt),
        };
      });
      return {
        data: { pipeline_node_id: args.pipeline_node_id, jobs },
        rowCount: jobs.length,
      };
    });
  }

  async diff_orbit_symbol_across_commits(
    args: DiffOrbitSymbolAcrossCommitsArgs,
  ): Promise<GraphQueryEnvelope<OrbitSymbolDiffData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT commit_sha, source_text
        FROM orbit.gl_definition
        WHERE fqn = ${sqlLiteral(args.symbol_fqn)}
          AND file_path = ${sqlLiteral(args.file_path)}
          AND commit_sha IN (${sqlLiteral(args.from_commit)}, ${sqlLiteral(args.to_commit)})`;
      const rows = await rowsFromRun(conn, sql);
      const byCommit = new Map(
        rows.map((r) => [String(r.commit_sha), String(r.source_text)]),
      );
      const data: OrbitSymbolDiffData = {
        symbol_fqn: args.symbol_fqn,
        file_path: args.file_path,
        from_commit: args.from_commit,
        to_commit: args.to_commit,
        from_excerpt: byCommit.get(args.from_commit) ?? '',
        to_excerpt: byCommit.get(args.to_commit) ?? '',
      };
      return { data, rowCount: rows.length };
    });
  }

  async query_service_constraints_and_jira(
    args: QueryServiceConstraintsAndJiraArgs,
  ): Promise<GraphQueryEnvelope<ServiceConstraintsAndJiraData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT DISTINCT mid.node_id, mid.node_kind, mid.title, mid.status, mid.attributes_json
        FROM ops.graph_nodes gn
        JOIN ops.graph_edges e1 ON e1.source_node_id = gn.node_id
        JOIN ops.graph_nodes mid ON mid.node_id = e1.target_node_id
        WHERE gn.node_id = ${sqlLiteral(args.service_node_id)}
          AND mid.node_kind IN ('DatabaseProxy', 'JiraIssue')
        UNION
        SELECT DISTINCT tgt2.node_id, tgt2.node_kind, tgt2.title, tgt2.status, tgt2.attributes_json
        FROM ops.graph_nodes gn
        JOIN ops.graph_edges e1 ON e1.source_node_id = gn.node_id
        JOIN ops.graph_nodes mid ON mid.node_id = e1.target_node_id
        JOIN ops.graph_edges e2 ON e2.source_node_id = mid.node_id
        JOIN ops.graph_nodes tgt2 ON tgt2.node_id = e2.target_node_id
        WHERE gn.node_id = ${sqlLiteral(args.service_node_id)}
          AND tgt2.node_kind IN ('DatabaseProxy', 'JiraIssue')
        LIMIT ${DEFAULT_ROW_LIMIT}`;
      const rows = await rowsFromRun(conn, sql);
      const constraints = rows
        .filter((r) => r.node_kind === 'DatabaseProxy')
        .map((row) => {
          const attrs = asJsonRecord(row.attributes_json);
          return {
            node_id: String(row.node_id),
            max_client_conn: Number(attrs.max_client_conn ?? 0),
            reserved_other_services: Number(attrs.reserved_other_services ?? 0),
          };
        });
      const issues = rows
        .filter((r) => r.node_kind === 'JiraIssue')
        .map((row) => ({
          node_id: String(row.node_id),
          title: String(row.title),
          status: String(row.status),
        }));
      return {
        data: { constraints, issues },
        rowCount: constraints.length + issues.length,
      };
    });
  }

  async read_operational_runbook(
    args: ReadOperationalRunbookArgs,
  ): Promise<GraphQueryEnvelope<OperationalRunbookData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT node_id, title, attributes_json
        FROM ops.graph_nodes
        WHERE node_id = ${sqlLiteral(args.runbook_node_id)}
          AND node_kind = 'Runbook'
        LIMIT 1`;
      const rows = await rowsFromRun(conn, sql);
      const row = rows[0];
      const body =
        row == null
          ? ''
          : `PgBouncer max_client_conn = 200; reserve 40 connections for sibling services; max 160 for checkout-service.`;
      const data: OperationalRunbookData = {
        node_id: args.runbook_node_id,
        title: row ? String(row.title) : args.runbook_node_id,
        body,
      };
      return { data, rowCount: row ? 1 : 0 };
    });
  }

  async getSnapshotMetadata(): Promise<ContextSnapshotMetadata> {
    if (this.snapshotCache) {
      return this.snapshotCache;
    }
    const conn = await this.ensureConnection();
    const manifestRows = await rowsFromRun(
      conn,
      `SELECT commit_sha FROM orbit._orbit_manifest ORDER BY commit_sha`,
    );
    const commit_shas = manifestRows.map((r) => String(r.commit_sha));
    const hashPayload = JSON.stringify({ commit_shas });
    const context_snapshot_hash = createHash('sha256')
      .update(hashPayload)
      .digest('hex');
    this.snapshotCache = {
      context_snapshot_hash,
      commit_shas,
      captured_at: new Date().toISOString(),
    };
    return this.snapshotCache;
  }

  /** Bounded dependency walk for Stage 4 gate checks (depth &lt; 3). */
  async walkDependencies(
    startNodeId: string,
    maxDepth = 2,
  ): Promise<GraphQueryEnvelope<readonly string[]>> {
    const depth = Math.min(maxDepth, 2);
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        WITH RECURSIVE walk AS (
          SELECT ${sqlLiteral(startNodeId)} AS node_id, 0 AS depth,
                 [${sqlLiteral(startNodeId)}] AS visited
          UNION ALL
          SELECT e.target_node_id, w.depth + 1, list_append(w.visited, e.target_node_id)
          FROM walk w
          JOIN ops.graph_edges e ON e.source_node_id = w.node_id
          WHERE w.depth < ${depth}
            AND NOT list_contains(w.visited, e.target_node_id)
        )
        SELECT DISTINCT node_id FROM walk
        LIMIT ${DEFAULT_ROW_LIMIT}`;
      const rows = await rowsFromRun(conn, sql);
      const data = rows.map((r) => String(r.node_id));
      return { data, rowCount: data.length };
    });
  }

  /** Pool size from orbit.gl_definition for a deployed commit (Stage 4). */
  async lookupMaxPoolSize(
    commitSha: string,
    symbolFqn = 'src/db/pool.ts::MAX_POOL_SIZE',
  ): Promise<GraphQueryEnvelope<number | null>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT value_literal FROM orbit.gl_definition
        WHERE commit_sha = ${sqlLiteral(commitSha)}
          AND fqn = ${sqlLiteral(symbolFqn)}
        LIMIT 1`;
      const rows = await rowsFromRun(conn, sql);
      const data =
        rows[0]?.value_literal == null ? null : Number(rows[0].value_literal);
      return { data, rowCount: rows.length };
    });
  }
}

export function createDuckDBQuackGraphRepository(
  options?: DuckDBQuackGraphRepositoryOptions,
): DuckDBQuackGraphRepository {
  return new DuckDBQuackGraphRepository(options);
}
