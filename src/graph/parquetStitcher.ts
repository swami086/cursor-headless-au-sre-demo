import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';

import type { CAUSAL_EDGE_KINDS } from '../contracts/literals.ts';

export const CONTAINER_NODE_KINDS = [
  'VPC',
  'Cluster',
  'Namespace',
  'placeholderExternalNode',
] as const;

export const PUBLISHER_LOCK_NAME = 'PUBLISHER.lock';
export const MAX_CAUSAL_HOPS = 8;
export const MAX_PATH_SLICE_NODES = 60;
export const MAX_UNPINNED_GENERATIONS = 5;
export const MAX_SNAPSHOT_DISK_BYTES = 500 * 1024 * 1024;

export type CausalEdgeKind = (typeof CAUSAL_EDGE_KINDS)[number];

export interface GraphNodeRow {
  readonly node_id: string;
  readonly node_kind: string;
  readonly source_system: string;
  readonly title: string;
  readonly status: string;
  readonly repo_slug: string | null;
  readonly commit_sha: string | null;
  readonly file_path: string | null;
  readonly symbol_fqn: string | null;
  readonly updated_at: string;
  readonly attributes_json: string;
}

export interface GraphEdgeRow {
  readonly edge_id: string;
  readonly source_node_id: string;
  readonly edge_kind: string;
  readonly target_node_id: string;
  readonly weight: number;
  readonly metadata_json: string | null;
}

export interface CausalPathRow {
  readonly generation_id: string;
  readonly root_node_id: string;
  readonly target_node_id: string;
  readonly hop_count: number;
  readonly path_node_ids: readonly string[];
  readonly path_edge_ids: readonly string[];
}

export interface OrbitManifestRow {
  readonly repo_slug: string;
  readonly repo_path: string;
  readonly project_id: number;
  readonly branch: string;
  readonly commit_sha: string;
  readonly status: string;
  readonly last_indexed_at: string;
}

export interface StitchGenerationDigests {
  readonly manifest_bundle_digest: string;
  readonly plugin_and_allowlist_digest: string;
  readonly tf_digest: string;
}

export interface ParquetStitcherPublishInput {
  readonly generation_tag: string;
  readonly commit_shas: readonly string[];
  readonly digests: StitchGenerationDigests;
  readonly scenario_nodes?: readonly GraphNodeRow[];
  readonly scenario_edges?: readonly GraphEdgeRow[];
  readonly terraform_nodes?: readonly GraphNodeRow[];
  readonly terraform_edges?: readonly GraphEdgeRow[];
  readonly webhook_nodes?: readonly GraphNodeRow[];
  readonly webhook_edges?: readonly GraphEdgeRow[];
  readonly cartography_jsonl?: string;
  readonly orbit_manifest?: readonly OrbitManifestRow[];
  readonly path_roots?: readonly string[];
  readonly path_targets?: readonly string[];
  readonly pinned_generation_tags?: readonly string[];
}

export interface ParquetStitcherPublishResult {
  readonly generation_id: string;
  readonly generation_dir: string;
  readonly context_snapshot_hash: string;
  readonly causal_path_count: number;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function sha256CanonicalHex(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export function nodeEdgeDigest(
  nodes: readonly GraphNodeRow[],
  edges: readonly GraphEdgeRow[],
): string {
  const sortedNodes = [...nodes].sort((a, b) => a.node_id.localeCompare(b.node_id));
  const sortedEdges = [...edges].sort((a, b) => a.edge_id.localeCompare(b.edge_id));
  return sha256CanonicalHex({ nodes: sortedNodes, edges: sortedEdges });
}

export function contextSnapshotHash(input: {
  readonly commit_shas: readonly string[];
  readonly generation_id: string;
  readonly manifest_bundle_digest: string;
  readonly node_edge_digest: string;
  readonly plugin_and_allowlist_digest: string;
  readonly tf_digest: string;
}): string {
  return sha256CanonicalHex({
    commit_shas: [...input.commit_shas].sort(),
    generation_id: input.generation_id,
    manifest_bundle_digest: input.manifest_bundle_digest,
    node_edge_digest: input.node_edge_digest,
    plugin_and_allowlist_digest: input.plugin_and_allowlist_digest,
    tf_digest: input.tf_digest,
  });
}

export function sliceCausalPath(
  pathNodeIds: readonly string[],
  pathEdgeIds: readonly string[],
  hop: number,
  maxNodes = MAX_PATH_SLICE_NODES,
): {
  readonly path_node_ids: readonly string[];
  readonly path_edge_ids: readonly string[];
  readonly truncated: boolean;
} {
  const cappedHop = Math.min(Math.max(hop, 1), MAX_CAUSAL_HOPS);
  const nodeSlice = pathNodeIds.slice(0, Math.min(cappedHop + 1, maxNodes));
  const edgeSlice = pathEdgeIds.slice(0, Math.min(cappedHop, maxNodes - 1));
  const truncated =
  nodeSlice.length < Math.min(pathNodeIds.length, cappedHop + 1)
    || nodeSlice.length >= maxNodes;
  return {
    path_node_ids: nodeSlice,
    path_edge_ids: edgeSlice,
    truncated,
  };
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function mergeNodes(
  base: Map<string, GraphNodeRow>,
  rows: readonly GraphNodeRow[] | undefined,
): void {
  if (!rows) return;
  for (const row of rows) {
    base.set(row.node_id, row);
  }
}

function mergeEdges(
  base: Map<string, GraphEdgeRow>,
  rows: readonly GraphEdgeRow[] | undefined,
): void {
  if (!rows) return;
  for (const row of rows) {
    base.set(row.edge_id, row);
  }
}

interface CartographyLine {
  readonly type?: string;
  readonly id?: string;
  readonly labels?: readonly string[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly start?: { readonly id?: string; readonly properties?: Readonly<Record<string, unknown>> };
  readonly end?: { readonly id?: string; readonly properties?: Readonly<Record<string, unknown>> };
  readonly label?: string;
}

function cartographyStableId(properties: Readonly<Record<string, unknown> | undefined>): string | null {
  if (!properties) return null;
  const raw = properties['id'];
  if (raw == null) return null;
  return String(raw);
}

export function mapCartographyJsonl(
  jsonl: string,
  nodes: Map<string, GraphNodeRow>,
  edges: Map<string, GraphEdgeRow>,
): Map<string, string> {
  const elementToNodeId = new Map<string, string>();
  const lines = jsonl.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  for (const line of lines) {
    let parsed: CartographyLine;
    try {
      parsed = JSON.parse(line) as CartographyLine;
    } catch {
      continue;
    }
    if (parsed.type === 'node') {
      const elementId = parsed.id ?? '';
      const stableId = cartographyStableId(parsed.properties);
      if (!stableId) continue;
      elementToNodeId.set(elementId, stableId);
      const label = parsed.labels?.[0] ?? 'CartographyAsset';
      const title = String(parsed.properties?.['name'] ?? stableId);
      nodes.set(stableId, {
        node_id: stableId,
        node_kind: label,
        source_system: 'cartography',
        title,
        status: 'indexed',
        repo_slug: null,
        commit_sha: null,
        file_path: null,
        symbol_fqn: null,
        updated_at: new Date().toISOString(),
        attributes_json: JSON.stringify(parsed.properties ?? {}),
      });
      continue;
    }
    if (parsed.type === 'relationship') {
      const startElement = parsed.start?.id ?? '';
      const endElement = parsed.end?.id ?? '';
      const source =
        cartographyStableId(parsed.start?.properties)
        ?? elementToNodeId.get(startElement);
      const target =
        cartographyStableId(parsed.end?.properties)
        ?? elementToNodeId.get(endElement);
      if (!source || !target) continue;
      const edge_id = `cart:${parsed.label ?? 'REL'}:${source}->${target}`;
      edges.set(edge_id, {
        edge_id,
        source_node_id: source,
        edge_kind: 'DEPENDS_ON',
        target_node_id: target,
        weight: 1,
        metadata_json: JSON.stringify({ cartography_label: parsed.label ?? 'REL' }),
      });
    }
  }
  return elementToNodeId;
}

function insertPlaceholderExternal(
  nodes: Map<string, GraphNodeRow>,
  missingId: string,
  hint?: string,
): void {
  const node_id = `external:${missingId}`;
  if (nodes.has(node_id)) return;
  nodes.set(node_id, {
    node_id,
    node_kind: 'placeholderExternalNode',
    source_system: 'stitcher',
    title: hint ?? missingId,
    status: 'synthetic',
    repo_slug: null,
    commit_sha: null,
    file_path: null,
    symbol_fqn: null,
    updated_at: new Date().toISOString(),
    attributes_json: JSON.stringify({ external_ref: missingId }),
  });
}

export function closeDanglingEndpoints(
  nodes: Map<string, GraphNodeRow>,
  edges: Map<string, GraphEdgeRow>,
): void {
  for (const edge of edges.values()) {
    if (!nodes.has(edge.source_node_id)) {
      insertPlaceholderExternal(nodes, edge.source_node_id);
    }
    if (!nodes.has(edge.target_node_id)) {
      insertPlaceholderExternal(nodes, edge.target_node_id);
    }
  }
}

export function assertZeroDanglingEdges(
  nodes: Map<string, GraphNodeRow>,
  edges: Map<string, GraphEdgeRow>,
): void {
  for (const edge of edges.values()) {
    if (!nodes.has(edge.source_node_id) || !nodes.has(edge.target_node_id)) {
      throw new Error(
        `dangling edge ${edge.edge_id}: ${edge.source_node_id} -> ${edge.target_node_id}`,
      );
    }
  }
}

function nodeDegree(edges: readonly GraphEdgeRow[]): Map<string, number> {
  const degree = new Map<string, number>();
  for (const edge of edges) {
    degree.set(edge.source_node_id, (degree.get(edge.source_node_id) ?? 0) + 1);
    degree.set(edge.target_node_id, (degree.get(edge.target_node_id) ?? 0) + 1);
  }
  return degree;
}

function isContainerKind(nodeKind: string): boolean {
  return (CONTAINER_NODE_KINDS as readonly string[]).includes(nodeKind);
}

export function endpointEligibleAsRelay(
  nodeId: string,
  nodeById: ReadonlyMap<string, GraphNodeRow>,
  degreeById: ReadonlyMap<string, number>,
  pathRoots: ReadonlySet<string>,
  pathTargets: ReadonlySet<string>,
): boolean {
  if (pathRoots.has(nodeId) || pathTargets.has(nodeId)) {
    return true;
  }
  const node = nodeById.get(nodeId);
  if (!node) return false;
  if (isContainerKind(node.node_kind)) return false;
  if ((degreeById.get(nodeId) ?? 0) > 50) return false;
  return true;
}

export function buildCausalEdges(
  graphEdges: readonly GraphEdgeRow[],
  nodeById: ReadonlyMap<string, GraphNodeRow>,
  pathRoots: ReadonlySet<string>,
  pathTargets: ReadonlySet<string>,
): GraphEdgeRow[] {
  const degreeById = nodeDegree(graphEdges);
  return graphEdges.filter((edge) =>
    endpointEligibleAsRelay(edge.source_node_id, nodeById, degreeById, pathRoots, pathTargets)
    && endpointEligibleAsRelay(edge.target_node_id, nodeById, degreeById, pathRoots, pathTargets));
}

export function discoverPathRootsAndTargets(
  nodes: readonly GraphNodeRow[],
  edges: readonly GraphEdgeRow[],
  explicitRoots?: readonly string[],
  explicitTargets?: readonly string[],
): { readonly roots: Set<string>; readonly targets: Set<string> } {
  const roots = new Set<string>(explicitRoots ?? []);
  const targets = new Set<string>(explicitTargets ?? []);
  for (const node of nodes) {
    if (node.node_kind === 'Service') {
      roots.add(node.node_id);
    }
    if (node.node_kind === 'Alert') {
      targets.add(node.node_id);
    }
  }
  for (const edge of edges) {
    if (edge.edge_kind === 'FIRED_ON') {
      targets.add(edge.source_node_id);
      roots.add(edge.target_node_id);
    }
  }
  return { roots, targets };
}

function lexComparePath(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const left = a[i] ?? '';
    const right = b[i] ?? '';
    const cmp = left.localeCompare(right);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

export function shortestLexPath(
  edges: readonly GraphEdgeRow[],
  root: string,
  target: string,
  maxHop = MAX_CAUSAL_HOPS,
): CausalPathRow | null {
  if (root === target) {
    return {
      generation_id: '',
      root_node_id: root,
      target_node_id: target,
      hop_count: 0,
      path_node_ids: [root],
      path_edge_ids: [],
    };
  }
  const adjacency = new Map<string, { target: string; edge_id: string }[]>();
  for (const edge of edges) {
    const bucket = adjacency.get(edge.source_node_id) ?? [];
    bucket.push({ target: edge.target_node_id, edge_id: edge.edge_id });
    adjacency.set(edge.source_node_id, bucket);
  }
  type QueueItem = {
    readonly node: string;
    readonly pathNodes: readonly string[];
    readonly pathEdges: readonly string[];
  };
  const queue: QueueItem[] = [{ node: root, pathNodes: [root], pathEdges: [] }];
  let best: QueueItem | null = null;
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (best && current.pathNodes.length > best.pathNodes.length) {
      continue;
    }
    if (current.pathNodes.length - 1 > maxHop) continue;
    if (current.node === target) {
      if (!best || current.pathNodes.length < best.pathNodes.length) {
        best = current;
      } else if (
        current.pathNodes.length === best.pathNodes.length
        && lexComparePath(current.pathNodes, best.pathNodes) < 0
      ) {
        best = current;
      }
      continue;
    }
    const next = adjacency.get(current.node) ?? [];
    for (const hop of next) {
      if (current.pathNodes.includes(hop.target)) continue;
      queue.push({
        node: hop.target,
        pathNodes: [...current.pathNodes, hop.target],
        pathEdges: [...current.pathEdges, hop.edge_id],
      });
    }
  }
  if (!best) return null;
  return {
    generation_id: '',
    root_node_id: root,
    target_node_id: target,
    hop_count: best.pathNodes.length - 1,
    path_node_ids: best.pathNodes,
    path_edge_ids: best.pathEdges,
  };
}

export function materializeCausalPaths(
  generationId: string,
  graphEdges: readonly GraphEdgeRow[],
  nodeById: ReadonlyMap<string, GraphNodeRow>,
  roots: ReadonlySet<string>,
  targets: ReadonlySet<string>,
): { readonly paths: CausalPathRow[]; readonly causalEdges: GraphEdgeRow[] } {
  const kept = new Map<string, GraphEdgeRow>();
  const paths: CausalPathRow[] = [];
  for (const root of roots) {
    for (const target of targets) {
      if (root === target) continue;
      const pairEdges = buildCausalEdges(
        graphEdges,
        nodeById,
        new Set([root]),
        new Set([target]),
      );
      for (const edge of pairEdges) kept.set(edge.edge_id, edge);
      const path = shortestLexPath(pairEdges, root, target);
      if (!path) continue;
      paths.push({ ...path, generation_id: generationId });
    }
  }
  return { paths, causalEdges: [...kept.values()] };
}

function fsyncPath(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function withPublisherLease<T>(
  snapshotsRoot: string,
  run: () => Promise<T>,
): Promise<T> {
  mkdirSync(snapshotsRoot, { recursive: true });
  const lockPath = join(snapshotsRoot, PUBLISHER_LOCK_NAME);
  const fd = openSync(lockPath, 'wx');
  try {
    writeSync(fd, `${process.pid}\n`);
    fsyncSync(fd);
    return await run();
  } finally {
    closeSync(fd);
    rmSync(lockPath, { force: true });
  }
}

function generationDirSize(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      total += generationDirSize(path);
    } else {
      total += stat.size;
    }
  }
  return total;
}

export function pruneGenerations(
  snapshotsRoot: string,
  pinnedTags: ReadonlySet<string>,
): void {
  const entries = readdirSync(snapshotsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('gen_'))
    .map((entry) => ({
      name: entry.name,
      path: join(snapshotsRoot, entry.name),
      mtimeMs: statSync(join(snapshotsRoot, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const keep = new Set<string>();
  for (const tag of pinnedTags) {
    keep.add(`gen_${tag}`);
  }
  const currentPath = join(snapshotsRoot, 'CURRENT');
  if (existsSync(currentPath)) {
    const current = readFileSync(currentPath, 'utf8').trim();
    if (current.startsWith('gen_')) keep.add(current);
  }
  let kept = 0;
  for (const entry of entries) {
    if (keep.has(entry.name)) continue;
    if (kept < MAX_UNPINNED_GENERATIONS) {
      keep.add(entry.name);
      kept += 1;
    }
  }
  let totalBytes = 0;
  for (const entry of entries) {
    if (keep.has(entry.name)) {
      totalBytes += generationDirSize(entry.path);
    }
  }
  for (const entry of entries) {
    if (keep.has(entry.name)) continue;
    if (totalBytes > MAX_SNAPSHOT_DISK_BYTES) {
      rmSync(entry.path, { recursive: true, force: true });
      continue;
    }
    if (!keep.has(entry.name)) {
      rmSync(entry.path, { recursive: true, force: true });
    }
  }
}

async function loadDuckdbPublisherConnection(): Promise<
  Awaited<ReturnType<DuckDBInstance['connect']>>
> {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  await connection.run('SET autoinstall_known_extensions = false;');
  await connection.run("SET memory_limit = '256MB';");
  await connection.run('SET threads = 2;');
  await connection.run('LOAD duckpgq;');
  return connection;
}

async function insertGraphTables(
  connection: Awaited<ReturnType<DuckDBInstance['connect']>>,
  nodes: readonly GraphNodeRow[],
  edges: readonly GraphEdgeRow[],
  causalNodes: readonly GraphNodeRow[],
  causalEdges: readonly GraphEdgeRow[],
  paths: readonly CausalPathRow[],
): Promise<void> {
  await connection.run('CREATE SCHEMA ops;');
  await connection.run(`CREATE TABLE ops.graph_nodes AS SELECT * FROM (VALUES ${nodes.length > 0 ? nodes.map((row) => `(
    ${sqlLiteral(row.node_id)},
    ${sqlLiteral(row.node_kind)},
    ${sqlLiteral(row.source_system)},
    ${sqlLiteral(row.title)},
    ${sqlLiteral(row.status)},
    ${row.repo_slug == null ? 'NULL' : sqlLiteral(row.repo_slug)},
    ${row.commit_sha == null ? 'NULL' : sqlLiteral(row.commit_sha)},
    ${row.file_path == null ? 'NULL' : sqlLiteral(row.file_path)},
    ${row.symbol_fqn == null ? 'NULL' : sqlLiteral(row.symbol_fqn)},
    CAST(${sqlLiteral(row.updated_at)} AS TIMESTAMP),
    CAST(${sqlLiteral(row.attributes_json)} AS JSON)
  )`).join(', ') : `(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL) WHERE 1=0`}) AS t(
      node_id, node_kind, source_system, title, status, repo_slug, commit_sha,
      file_path, symbol_fqn, updated_at, attributes_json
    )`);
  await connection.run(`CREATE TABLE ops.graph_edges AS SELECT * FROM (VALUES ${edges.length > 0 ? edges.map((row) => `(
    ${sqlLiteral(row.edge_id)},
    ${sqlLiteral(row.source_node_id)},
    ${sqlLiteral(row.edge_kind)},
    ${sqlLiteral(row.target_node_id)},
    ${row.weight},
    ${row.metadata_json == null ? 'NULL' : `CAST(${sqlLiteral(row.metadata_json)} AS JSON)`}
  )`).join(', ') : `(NULL,NULL,NULL,NULL,NULL,NULL) WHERE 1=0`}) AS t(
      edge_id, source_node_id, edge_kind, target_node_id, weight, metadata_json
    )`);
  await connection.run(`CREATE TABLE ops.causal_nodes AS SELECT * FROM (VALUES ${causalNodes.length > 0 ? causalNodes.map((row) => `(
    ${sqlLiteral(row.node_id)},
    ${sqlLiteral(row.node_kind)},
    ${sqlLiteral(row.source_system)},
    ${sqlLiteral(row.title)},
    ${sqlLiteral(row.status)},
    ${row.repo_slug == null ? 'NULL' : sqlLiteral(row.repo_slug)},
    ${row.commit_sha == null ? 'NULL' : sqlLiteral(row.commit_sha)},
    ${row.file_path == null ? 'NULL' : sqlLiteral(row.file_path)},
    ${row.symbol_fqn == null ? 'NULL' : sqlLiteral(row.symbol_fqn)},
    CAST(${sqlLiteral(row.updated_at)} AS TIMESTAMP),
    CAST(${sqlLiteral(row.attributes_json)} AS JSON)
  )`).join(', ') : `(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL) WHERE 1=0`}) AS t(
      node_id, node_kind, source_system, title, status, repo_slug, commit_sha,
      file_path, symbol_fqn, updated_at, attributes_json
    )`);
  await connection.run(`CREATE TABLE ops.causal_edges AS SELECT * FROM (VALUES ${causalEdges.length > 0 ? causalEdges.map((row) => `(
    ${sqlLiteral(row.edge_id)},
    ${sqlLiteral(row.source_node_id)},
    ${sqlLiteral(row.edge_kind)},
    ${sqlLiteral(row.target_node_id)},
    ${row.weight},
    ${row.metadata_json == null ? 'NULL' : `CAST(${sqlLiteral(row.metadata_json)} AS JSON)`}
  )`).join(', ') : `(NULL,NULL,NULL,NULL,NULL,NULL) WHERE 1=0`}) AS t(
      edge_id, source_node_id, edge_kind, target_node_id, weight, metadata_json
    )`);
  await connection.run(`CREATE TABLE ops.causal_paths (
    generation_id VARCHAR NOT NULL,
    root_node_id VARCHAR NOT NULL,
    target_node_id VARCHAR NOT NULL,
    hop_count INTEGER NOT NULL,
    path_node_ids VARCHAR[] NOT NULL,
    path_edge_ids VARCHAR[] NOT NULL
  );`);
  for (const path of paths) {
    const nodeList = path.path_node_ids.map((id) => sqlLiteral(id)).join(', ');
    const edgeList = path.path_edge_ids.map((id) => sqlLiteral(id)).join(', ');
    await connection.run(`
      INSERT INTO ops.causal_paths VALUES (
        ${sqlLiteral(path.generation_id)},
        ${sqlLiteral(path.root_node_id)},
        ${sqlLiteral(path.target_node_id)},
        ${path.hop_count},
        [${nodeList}],
        [${edgeList}]
      )`);
  }
  await connection.run(`
    CREATE OR REPLACE PROPERTY GRAPH ops.causal_graph
      VERTEX TABLES (ops.causal_nodes)
      EDGE TABLES (
        ops.causal_edges
          SOURCE KEY (source_node_id) REFERENCES ops.causal_nodes (node_id)
          DESTINATION KEY (target_node_id) REFERENCES ops.causal_nodes (node_id)
      );`);
}

export async function publishParquetGeneration(
  snapshotsRoot: string,
  input: ParquetStitcherPublishInput,
): Promise<ParquetStitcherPublishResult> {
  return withPublisherLease(snapshotsRoot, async () => {
    const nodes = new Map<string, GraphNodeRow>();
    const edges = new Map<string, GraphEdgeRow>();
    mergeNodes(nodes, input.scenario_nodes);
    mergeEdges(edges, input.scenario_edges);
    mergeNodes(nodes, input.terraform_nodes);
    mergeEdges(edges, input.terraform_edges);
    mergeNodes(nodes, input.webhook_nodes);
    mergeEdges(edges, input.webhook_edges);
    if (input.cartography_jsonl) {
      mapCartographyJsonl(input.cartography_jsonl, nodes, edges);
    }
    closeDanglingEndpoints(nodes, edges);
    assertZeroDanglingEdges(nodes, edges);
    const nodeRows = [...nodes.values()];
    const edgeRows = [...edges.values()];
    const { roots, targets } = discoverPathRootsAndTargets(
      nodeRows,
      edgeRows,
      input.path_roots,
      input.path_targets,
    );
    const nodeById = new Map(nodeRows.map((row) => [row.node_id, row]));
    const generation_id = input.generation_tag;
    const { paths: causalPaths, causalEdges: causalEdgeRows } = materializeCausalPaths(
      generation_id,
      edgeRows,
      nodeById,
      roots,
      targets,
    );
    const causalNodeIds = new Set<string>([...roots, ...targets]);
    for (const edge of causalEdgeRows) {
      causalNodeIds.add(edge.source_node_id);
      causalNodeIds.add(edge.target_node_id);
    }
    const causalNodes = nodeRows.filter((row) => causalNodeIds.has(row.node_id));
    const node_edge_digest = nodeEdgeDigest(nodeRows, edgeRows);
    const hash = contextSnapshotHash({
      commit_shas: input.commit_shas,
      generation_id,
      manifest_bundle_digest: input.digests.manifest_bundle_digest,
      node_edge_digest,
      plugin_and_allowlist_digest: input.digests.plugin_and_allowlist_digest,
      tf_digest: input.digests.tf_digest,
    });
    const generationDirName = `gen_${input.generation_tag}`;
    const finalDir = join(snapshotsRoot, generationDirName);
    const tempDir = join(snapshotsRoot, `.tmp_${input.generation_tag}_${process.pid}`);
    mkdirSync(tempDir, { recursive: true });
    const manifest = {
      generation_id,
      context_snapshot_hash: hash,
      commit_shas: input.commit_shas,
      manifest_bundle_digest: input.digests.manifest_bundle_digest,
      node_edge_digest,
      plugin_and_allowlist_digest: input.digests.plugin_and_allowlist_digest,
      tf_digest: input.digests.tf_digest,
      captured_at: new Date().toISOString(),
    };
    writeFileSync(join(tempDir, 'manifest.json'), `${canonicalJson(manifest)}\n`, 'utf8');
    const connection = await loadDuckdbPublisherConnection();
    try {
      await insertGraphTables(connection, nodeRows, edgeRows, causalNodes, causalEdgeRows, causalPaths);
      const exports = [
        'graph_nodes',
        'graph_edges',
        'causal_nodes',
        'causal_edges',
        'causal_paths',
      ];
      for (const table of exports) {
        const out = join(tempDir, `ops.${table}.parquet`);
        await connection.run(
          `COPY (SELECT * FROM ops.${table}) TO ${sqlLiteral(out)} (FORMAT PARQUET);`,
        );
        fsyncPath(out);
      }
    } finally {
      connection.closeSync();
    }
    fsyncDir(tempDir);
    if (existsSync(finalDir)) {
      rmSync(finalDir, { recursive: true, force: true });
    }
    renameSync(tempDir, finalDir);
    fsyncDir(snapshotsRoot);
    writeFileSync(join(snapshotsRoot, 'CURRENT'), `${generationDirName}\n`);
    fsyncPath(join(snapshotsRoot, 'CURRENT'));
    pruneGenerations(snapshotsRoot, new Set(input.pinned_generation_tags ?? []));
    return {
      generation_id,
      generation_dir: finalDir,
      context_snapshot_hash: hash,
      causal_path_count: causalPaths.length,
    };
  });
}

export function writePublisherLockMarker(snapshotsRoot: string): string {
  return join(snapshotsRoot, PUBLISHER_LOCK_NAME);
}
