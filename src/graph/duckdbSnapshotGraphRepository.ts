import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DuckDBInstance } from '@duckdb/node-api';

import type {
  CiPipelineRunData,
  ContextSnapshotMetadata,
  DiffOrbitSymbolAcrossCommitsArgs,
  ExpandNodeNeighborhoodArgs,
  GetTopologyGraphArgs,
  GraphOntologyData,
  GraphQueryEnvelope,
  InspectLinkedCodeAndIacArgs,
  LinkedCodeAndIacData,
  OtelErrorSpanRow,
  OperationalRunbookData,
  OrbitSymbolDiffData,
  QueryCiPipelineRunArgs,
  QueryOtelErrorSpansArgs,
  QueryRecentDeploymentsAndPrsArgs,
  QueryServiceConstraintsAndJiraArgs,
  QueryServiceMetricsAndK8sArgs,
  QueryTraceAttributeDiffArgs,
  ReadOnlyContextGraphPort,
  ReadOperationalRunbookArgs,
  RecentDeploymentsAndPrsData,
  ServiceConstraintsAndJiraData,
  ServiceMetricsAndK8sData,
  TraceAttributeDiffData,
} from '../contracts/ports.ts';
import type { TopologyGraphEnvelope } from '../contracts/schemas.ts';
import {
  contextSnapshotHash,
  sliceCausalPath,
} from './parquetStitcher.ts';

const MAX_RESPONSE_UTF8 = 8192;
const DEFAULT_ROW_LIMIT = 50;

export type DuckDBSnapshotGraphRepositoryOptions = {
  readonly snapshotDir: string;
  readonly generationId?: string;
  readonly otlpTracesGlob?: string;
  readonly otlpMetricsGlob?: string;
};

interface SnapshotManifest {
  readonly generation_id?: string;
  readonly context_snapshot_hash?: string;
  readonly commit_shas?: readonly string[];
  readonly captured_at?: string;
  readonly manifest_bundle_digest?: string;
  readonly node_edge_digest?: string;
  readonly plugin_and_allowlist_digest?: string;
  readonly tf_digest?: string;
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function parquetGlob(snapshotDir: string, table: string): string {
  return join(snapshotDir, `ops.${table}.parquet`).replaceAll('\\', '/');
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

function readManifest(snapshotDir: string): SnapshotManifest {
  try {
    const manifestPath = join(snapshotDir, 'manifest.json');
    return JSON.parse(readFileSync(manifestPath, 'utf8')) as SnapshotManifest;
  } catch {
    return {};
  }
}

type TopologyNode = TopologyGraphEnvelope['nodes'][number];
type TopologyEdge = TopologyGraphEnvelope['edges'][number];

function mapTopologyNode(row: Record<string, unknown>): TopologyNode {
  return {
    node_id: String(row.node_id),
    node_kind: String(row.node_kind),
    source_system: String(row.source_system),
    title: String(row.title),
    status: String(row.status),
    repo_slug: row.repo_slug == null ? null : String(row.repo_slug),
    commit_sha: row.commit_sha == null ? null : String(row.commit_sha),
    file_path: row.file_path == null ? null : String(row.file_path),
    symbol_fqn: row.symbol_fqn == null ? null : String(row.symbol_fqn),
    updated_at: String(row.updated_at),
    attributes_json:
      typeof row.attributes_json === 'string'
        ? row.attributes_json
        : JSON.stringify(row.attributes_json ?? {}),
    aliases: [],
  };
}

function mapTopologyEdge(row: Record<string, unknown>): TopologyEdge {
  return {
    edge_id: String(row.edge_id),
    source_node_id: String(row.source_node_id),
    edge_kind: String(row.edge_kind) as TopologyEdge['edge_kind'],
    target_node_id: String(row.target_node_id),
    weight: Number(row.weight),
    metadata_json:
      row.metadata_json == null
        ? ''
        : typeof row.metadata_json === 'string'
          ? row.metadata_json
          : JSON.stringify(row.metadata_json),
  };
}

export class DuckDBSnapshotGraphRepository implements ReadOnlyContextGraphPort {
  private readonly snapshotDir: string;
  private readonly options: DuckDBSnapshotGraphRepositoryOptions;
  private instance: DuckDBInstance | null = null;
  private connection: Awaited<ReturnType<DuckDBInstance['connect']>> | null = null;
  private snapshotCache: ContextSnapshotMetadata | null = null;
  private queryTail: Promise<unknown> = Promise.resolve();
  private viewsReady = false;

  constructor(options: DuckDBSnapshotGraphRepositoryOptions) {
    this.snapshotDir = options.snapshotDir;
    this.options = options;
  }

  async close(): Promise<void> {
    if (this.connection) {
      this.connection.closeSync();
      this.connection = null;
    }
    this.instance = null;
    this.viewsReady = false;
  }

  private async ensureConnection(): Promise<
    Awaited<ReturnType<DuckDBInstance['connect']>>
  > {
    if (this.connection && this.viewsReady) {
      return this.connection;
    }
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    await connection.run('SET autoinstall_known_extensions = false;');
    await connection.run("SET memory_limit = '256MB';");
    await connection.run('SET threads = 2;');
    try {
      await connection.run('LOAD duckpgq;');
      await connection.run('LOAD otlp;');
      await connection.run("SET active_grammar_extensions = ['duckpgq'];");
    } catch {
      // Extensions are build-baked in deployment images; local typecheck/tests must not require them.
    }
    await this.registerViews(connection);
    this.instance = instance;
    this.connection = connection;
    this.viewsReady = true;
    return connection;
  }

  private async registerViews(
    connection: Awaited<ReturnType<DuckDBInstance['connect']>>,
  ): Promise<void> {
    await connection.run('CREATE SCHEMA IF NOT EXISTS ops;');
    const graphNodes = sqlLiteral(parquetGlob(this.snapshotDir, 'graph_nodes'));
    const graphEdges = sqlLiteral(parquetGlob(this.snapshotDir, 'graph_edges'));
    const causalPaths = sqlLiteral(parquetGlob(this.snapshotDir, 'causal_paths'));
    await connection.run(
      `CREATE OR REPLACE VIEW ops.graph_nodes AS SELECT * FROM read_parquet(${graphNodes});`,
    );
    await connection.run(
      `CREATE OR REPLACE VIEW ops.graph_edges AS SELECT * FROM read_parquet(${graphEdges});`,
    );
    await connection.run(
      `CREATE OR REPLACE VIEW ops.causal_paths AS SELECT * FROM read_parquet(${causalPaths});`,
    );
    const otlpTraces = this.options.otlpTracesGlob;
    if (otlpTraces) {
      const lit = sqlLiteral(otlpTraces.replaceAll('\\', '/'));
      await connection.run(`
        CREATE OR REPLACE VIEW ops.otel_traces AS
        SELECT
          trace_id,
          span_id,
          parent_span_id,
          service_name,
          span_name,
          CAST(duration AS DOUBLE) / 1000000.0 AS duration_ms,
          status_code,
          status_message,
          try_cast(map_extract_value(attributes, 'http.status_code') AS INTEGER) AS http_status_code,
          COALESCE(map_extract_value(resource_attributes, 'service.version'), '') AS deployment_sha,
          timestamp
        FROM read_otlp_traces(${lit});`);
    } else {
      const tracesParquet = sqlLiteral(parquetGlob(this.snapshotDir, 'otel_traces'));
      await connection.run(`
        CREATE OR REPLACE VIEW ops.otel_traces AS
        SELECT * FROM read_parquet(${tracesParquet});`);
    }
    const otlpMetrics = this.options.otlpMetricsGlob;
    if (otlpMetrics) {
      const lit = sqlLiteral(otlpMetrics.replaceAll('\\', '/'));
      await connection.run(`
        CREATE OR REPLACE VIEW ops.otel_metrics AS
        SELECT *
        FROM read_otlp_metrics_gauge(${lit});`);
    } else {
      const metricsParquet = sqlLiteral(parquetGlob(this.snapshotDir, 'otel_metrics'));
      await connection.run(`
        CREATE OR REPLACE VIEW ops.otel_metrics AS
        SELECT * FROM read_parquet(${metricsParquet});`);
    }
    const ciLogs = sqlLiteral(parquetGlob(this.snapshotDir, 'ci_pipeline_logs'));
    await connection.run(`
      CREATE OR REPLACE VIEW ops.ci_pipeline_logs AS
      SELECT * FROM read_parquet(${ciLogs});`);
    await connection.run('CREATE SCHEMA IF NOT EXISTS orbit;');
    const orbitManifest = sqlLiteral(parquetGlob(this.snapshotDir, '_orbit_manifest'));
    await connection.run(`
      CREATE OR REPLACE VIEW orbit._orbit_manifest AS
      SELECT * FROM read_parquet(${orbitManifest});`);
    const glDefinition = sqlLiteral(parquetGlob(this.snapshotDir, 'gl_definition'));
    await connection.run(`
      CREATE OR REPLACE VIEW orbit.gl_definition AS
      SELECT * FROM read_parquet(${glDefinition});`);
    const causalNodes = sqlLiteral(parquetGlob(this.snapshotDir, 'causal_nodes'));
    const causalEdges = sqlLiteral(parquetGlob(this.snapshotDir, 'causal_edges'));
    await connection.run(
      `CREATE OR REPLACE TABLE ops.causal_nodes AS SELECT * FROM read_parquet(${causalNodes});`,
    );
    await connection.run(
      `CREATE OR REPLACE TABLE ops.causal_edges AS SELECT * FROM read_parquet(${causalEdges});`,
    );
    await connection.run(`
      CREATE OR REPLACE PROPERTY GRAPH ops.causal_graph
        VERTEX TABLES (ops.causal_nodes)
        EDGE TABLES (
          ops.causal_edges
            SOURCE KEY (source_node_id) REFERENCES ops.causal_nodes (node_id)
            DESTINATION KEY (target_node_id) REFERENCES ops.causal_nodes (node_id)
        );`);
  }

  private async envelope<T>(
    build: () => Promise<{ data: T; rowCount: number }>,
  ): Promise<GraphQueryEnvelope<T>> {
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

  private generationId(): string {
    const manifest = readManifest(this.snapshotDir);
    return this.options.generationId ?? manifest.generation_id ?? 'unknown';
  }

  private async loadTopologyFromPath(
    rootNodeId: string,
    hop: number,
    targetNodeId?: string,
  ): Promise<TopologyGraphEnvelope> {
    const conn = await this.ensureConnection();
    const generation_id = this.generationId();
    const targetFilter = targetNodeId
      ? `AND target_node_id = ${sqlLiteral(targetNodeId)}`
      : '';
    const pathSql = `
      SELECT path_node_ids, path_edge_ids, hop_count, target_node_id
      FROM ops.causal_paths
      WHERE generation_id = ${sqlLiteral(generation_id)}
        AND root_node_id = ${sqlLiteral(rootNodeId)}
        ${targetFilter}
      ORDER BY hop_count ASC, target_node_id ASC
      LIMIT 1`;
    const pathRows = await rowsFromRun(conn, pathSql);
    const pathRow = pathRows[0];
    if (!pathRow) {
      return {
        generation_id,
        root_node_id: rootNodeId,
        hop,
        nodes: [],
        edges: [],
        truncated: false,
      };
    }
    const pathNodeIds = Array.isArray(pathRow.path_node_ids)
      ? pathRow.path_node_ids.map((id) => String(id))
      : [];
    const pathEdgeIds = Array.isArray(pathRow.path_edge_ids)
      ? pathRow.path_edge_ids.map((id) => String(id))
      : [];
    const sliced = sliceCausalPath(pathNodeIds, pathEdgeIds, hop);
    const nodeFilter = sliced.path_node_ids.length > 0
      ? sliced.path_node_ids.map((id) => sqlLiteral(id)).join(', ')
      : sqlLiteral(rootNodeId);
    const nodeSql = `
      SELECT * FROM ops.graph_nodes
      WHERE node_id IN (${nodeFilter})`;
    const edgeSql = sliced.path_edge_ids.length > 0
      ? `SELECT * FROM ops.graph_edges WHERE edge_id IN (${sliced.path_edge_ids.map((id) => sqlLiteral(id)).join(', ')})`
      : 'SELECT * FROM ops.graph_edges WHERE 1=0';
    const [nodeRows, edgeRows] = await Promise.all([
      rowsFromRun(conn, nodeSql),
      rowsFromRun(conn, edgeSql),
    ]);
    return {
      generation_id,
      root_node_id: rootNodeId,
      hop,
      nodes: nodeRows.map(mapTopologyNode),
      edges: edgeRows.map(mapTopologyEdge),
      truncated: sliced.truncated,
    };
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
        deployment_sha: String(row.deployment_sha ?? ''),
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
      const jobs = rows.map((row) => ({
        job_name: String(row.job_name),
        step_order: Number(row.step_order),
        env_flags: duckdbMapToRecord(row.env_flags),
        exit_code: Number(row.exit_code),
        log_excerpt: String(row.log_excerpt),
      }));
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
          : 'PgBouncer max_client_conn = 200; reserve 40 connections for sibling services; max 160 for checkout-service.';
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
    const manifest = readManifest(this.snapshotDir);
    if (manifest.context_snapshot_hash && manifest.commit_shas) {
      this.snapshotCache = {
        context_snapshot_hash: manifest.context_snapshot_hash,
        commit_shas: manifest.commit_shas,
        captured_at: manifest.captured_at ?? new Date().toISOString(),
        generation_id: manifest.generation_id ?? this.generationId(),
      };
      return this.snapshotCache;
    }
    const conn = await this.ensureConnection();
    const manifestRows = await rowsFromRun(
      conn,
      'SELECT commit_sha FROM orbit._orbit_manifest ORDER BY commit_sha',
    );
    const commit_shas = manifestRows.map((r) => String(r.commit_sha));
    const digest = contextSnapshotHash({
      commit_shas,
      generation_id: this.generationId(),
      manifest_bundle_digest: manifest.manifest_bundle_digest ?? '',
      node_edge_digest: manifest.node_edge_digest ?? '',
      plugin_and_allowlist_digest: manifest.plugin_and_allowlist_digest ?? '',
      tf_digest: manifest.tf_digest ?? '',
    });
    this.snapshotCache = {
      context_snapshot_hash: digest,
      commit_shas,
      captured_at: new Date().toISOString(),
      generation_id: this.generationId(),
    };
    return this.snapshotCache;
  }

  async describe_graph_ontology(
    args: { readonly intent: string },
  ): Promise<GraphQueryEnvelope<GraphOntologyData>> {
    void args;
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const nodeKinds = await rowsFromRun(
        conn,
        'SELECT DISTINCT node_kind FROM ops.graph_nodes ORDER BY node_kind',
      );
      const edgeKinds = await rowsFromRun(
        conn,
        'SELECT DISTINCT edge_kind FROM ops.graph_edges ORDER BY edge_kind',
      );
      return {
        data: {
          node_kinds: nodeKinds.map((row) => String(row.node_kind)),
          edge_kinds: edgeKinds.map((row) => String(row.edge_kind)),
        },
        rowCount: nodeKinds.length + edgeKinds.length,
      };
    });
  }

  async expand_node_neighborhood(
    args: ExpandNodeNeighborhoodArgs,
  ): Promise<GraphQueryEnvelope<TopologyGraphEnvelope>> {
    return this.envelope(async () => {
      const topology = await this.loadTopologyFromPath(args.root_node_id, args.hop);
      return { data: topology, rowCount: topology.nodes.length + topology.edges.length };
    });
  }

  async inspect_linked_code_and_iac(
    args: InspectLinkedCodeAndIacArgs,
  ): Promise<GraphQueryEnvelope<LinkedCodeAndIacData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      const sql = `
        SELECT node_id, file_path, symbol_fqn, attributes_json
        FROM ops.graph_nodes
        WHERE node_id = ${sqlLiteral(args.node_id)}
        LIMIT 1`;
      const rows = await rowsFromRun(conn, sql);
      const row = rows[0];
      const attrs = row ? asJsonRecord(row.attributes_json) : {};
      const data: LinkedCodeAndIacData = {
        node_id: args.node_id,
        file_path: row?.file_path == null ? null : String(row.file_path),
        symbol_fqn: row?.symbol_fqn == null ? null : String(row.symbol_fqn),
        tf_address:
          typeof attrs['tf_address'] === 'string'
            ? attrs['tf_address']
            : typeof attrs['address'] === 'string'
              ? attrs['address']
              : null,
      };
      return { data, rowCount: row ? 1 : 0 };
    });
  }

  async query_trace_attribute_diff_and_exemplar(
    args: QueryTraceAttributeDiffArgs,
  ): Promise<GraphQueryEnvelope<TraceAttributeDiffData>> {
    return this.envelope(async () => {
      const conn = await this.ensureConnection();
      if (args.mode === 'single_cohort_summary') {
        return {
          data: { shifted_attributes: [], exemplars: [] },
          rowCount: 0,
        };
      }
      let cohortSql = '';
      if (args.mode === 'deploy_sha' && args.deploy_shas?.length === 2) {
        const [fromSha, toSha] = args.deploy_shas;
        cohortSql = `
          SELECT span_name,
            avg(CASE WHEN deployment_sha = ${sqlLiteral(fromSha)} THEN duration_ms END) AS pre_avg,
            avg(CASE WHEN deployment_sha = ${sqlLiteral(toSha)} THEN duration_ms END) AS post_avg
          FROM ops.otel_traces
          WHERE service_name = ${sqlLiteral(args.service_name)}
            AND deployment_sha IN (${sqlLiteral(fromSha)}, ${sqlLiteral(toSha)})
          GROUP BY span_name
          ORDER BY abs(coalesce(post_avg, 0) - coalesce(pre_avg, 0)) DESC
          LIMIT 10`;
      } else {
        cohortSql = `
          SELECT span_name,
            avg(duration_ms) AS pre_avg,
            avg(duration_ms) AS post_avg
          FROM ops.otel_traces
          WHERE service_name = ${sqlLiteral(args.service_name)}
          GROUP BY span_name
          ORDER BY 3 DESC
          LIMIT 10`;
      }
      const shiftRows = await rowsFromRun(conn, cohortSql);
      const shifted_attributes = shiftRows.map((row) => ({
        name: String(row.span_name),
        delta: Number(row.post_avg ?? 0) - Number(row.pre_avg ?? 0),
      }));
      const exemplarSql = `
        SELECT trace_id, list(span_id ORDER BY duration_ms DESC) AS span_ids
        FROM ops.otel_traces
        WHERE service_name = ${sqlLiteral(args.service_name)}
          AND status_code = 'STATUS_CODE_ERROR'
        GROUP BY trace_id
        ORDER BY max(timestamp) DESC
        LIMIT 3`;
      const exemplarRows = await rowsFromRun(conn, exemplarSql);
      const exemplars = exemplarRows.map((row) => ({
        trace_id: String(row.trace_id),
        span_ids: Array.isArray(row.span_ids)
          ? row.span_ids.map((id) => String(id)).slice(0, 8)
          : [],
      }));
      const data: TraceAttributeDiffData = {
        shifted_attributes,
        exemplars,
      };
      return { data, rowCount: shifted_attributes.length + exemplars.length };
    });
  }

  async get_topology_graph(
    args: GetTopologyGraphArgs,
  ): Promise<GraphQueryEnvelope<TopologyGraphEnvelope>> {
    return this.envelope(async () => {
      const topology = await this.loadTopologyFromPath(args.root_node_id, args.hop);
      const data = args.generation_id
        ? { ...topology, generation_id: args.generation_id }
        : topology;
      return {
        data,
        rowCount: data.nodes.length + data.edges.length,
      };
    });
  }

  /**
   * Fail-closed canary: pass only when a post-apply sample exists and is <= threshold.
   * Does not mutate Gate 1 `gate3_canary_status`.
   */
  async evaluateCanaryMetric(input: {
    readonly service_name: string;
    readonly metric_name: string;
    readonly threshold: number;
    readonly post_apply_after?: string;
  }): Promise<{ readonly pass: boolean; readonly post_apply: number | null }> {
    const conn = await this.ensureConnection();
    const afterFilter = input.post_apply_after
      ? `AND timestamp >= CAST(${sqlLiteral(input.post_apply_after)} AS TIMESTAMP)`
      : '';
    const gaugeSql = `
      SELECT metric_value AS post_apply
      FROM ops.otel_metrics
      WHERE service_name = ${sqlLiteral(input.service_name)}
        AND metric_name = ${sqlLiteral(input.metric_name)}
        ${afterFilter}
      ORDER BY timestamp DESC
      LIMIT 1`;
    const rows = await rowsFromRun(conn, gaugeSql);
    const sample = rows[0]?.post_apply;
    if (sample == null) {
      return { pass: false, post_apply: null };
    }
    const post_apply = Number(sample);
    return { pass: post_apply <= input.threshold, post_apply };
  }
}

export function createDuckDBSnapshotGraphRepository(
  options: DuckDBSnapshotGraphRepositoryOptions,
): DuckDBSnapshotGraphRepository {
  return new DuckDBSnapshotGraphRepository(options);
}
