import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CartographySyncActivities } from '../workflows/cartographySyncWorkflow.ts';
import { publishParquetGeneration, sha256CanonicalHex } from '../graph/parquetStitcher.ts';
import { openRuntimeStateStore } from '../control-plane/runtimeStateStore.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const IMPORT_JSONL = '/var/lib/neo4j/import/cartography.jsonl';

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (entry.isFile()) out.push(path);
  }
  return out.sort();
}

function digestFiles(paths: readonly string[]): string {
  const payload: Record<string, string> = {};
  for (const path of paths) payload[relative(ROOT, path)] = readFileSync(path, 'utf8');
  return sha256CanonicalHex(payload);
}

function componentDigests(): {
  manifest_bundle_digest: string;
  plugin_and_allowlist_digest: string;
  tf_digest: string;
} {
  return {
    manifest_bundle_digest: digestFiles([
      ...filesUnder(join(ROOT, 'scenarios')),
      ...filesUnder(join(ROOT, 'policies')),
    ]),
    plugin_and_allowlist_digest: digestFiles([
      join(ROOT, 'config/mcp-allowlist.json'),
      ...filesUnder(join(ROOT, 'agents/packed')),
    ]),
    tf_digest: digestFiles(filesUnder(join(ROOT, 'infra'))),
  };
}

async function pinnedTags(env: NodeJS.ProcessEnv): Promise<string[]> {
  const sqlitePath = env.RUNTIME_STATE_SQLITE ?? join(ROOT, 'data', 'runtime_state.sqlite');
  if (!existsSync(sqlitePath)) return [];
  const store = await openRuntimeStateStore({ driver: 'sqlite', sqlitePath });
  try {
    return [...await store.listOpenSagaGenerationTags()];
  } finally {
    await store.close();
  }
}

function jsonlPath(env: NodeJS.ProcessEnv): string | null {
  const configured = env.CARTOGRAPHY_JSONL;
  if (!configured) return null;
  return configured;
}

export function createCartographySyncActivities(
  snapshotsRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): CartographySyncActivities {
  return {
    async runCartographyOnce() {
      /* Compose one-shot `cartography` performs the sync. This activity does not spawn it. */
    },
    async exportApocJsonl() {
      const path = jsonlPath(env);
      if (!path) return { jsonl_path: null };
      const deadline = Date.now() + 120_000;
      while (!existsSync(path)) {
        if (Date.now() > deadline) throw new Error(`apoc export missing at ${path}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return { jsonl_path: path };
    },
    async publishParquetGeneration(input) {
      const configured = jsonlPath(env);
      const cartography_jsonl = configured && existsSync(configured)
        ? readFileSync(configured, 'utf8')
        : undefined;
      const result = await publishParquetGeneration(snapshotsRoot, {
        generation_tag: input.generation_tag,
        commit_shas: [],
        digests: componentDigests(),
        cartography_jsonl,
        pinned_generation_tags: await pinnedTags(env),
      });
      return { generation_id: result.generation_id };
    },
  };
}

export async function startIngestionWorker(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const address = env.TEMPORAL_ADDRESS;
  if (!address) return;

  const { Worker, NativeConnection } = await import('@temporalio/worker');
  const snapshotsRoot = env.CONTEXT_GRAPH_SNAPSHOT_DIR ?? join(ROOT, 'data', 'snapshots');
  const bundlePath = join(ROOT, 'dist/workflow-bundle.js');
  const code = readFileSync(bundlePath, 'utf8');
  const connection = await NativeConnection.connect({ address });
  const activities = createCartographySyncActivities(snapshotsRoot, env);
  const worker = await Worker.create({
    connection,
    namespace: env.TEMPORAL_NAMESPACE ?? 'default',
    taskQueue: 'cartography-sync',
    workflowBundle: { code },
    activities,
  });
  void worker.run();
}

export const CARTOGRAPHY_IMPORT_JSONL = IMPORT_JSONL;
