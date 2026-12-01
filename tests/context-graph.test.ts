import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { DuckDBInstance } from '@duckdb/node-api';

import {
  createDuckDBQuackGraphRepository,
  type DuckDBQuackGraphRepository,
} from '../src/graph/duckdbQuackGraphRepository.ts';

const HOST_ORBIT_PATH = join(homedir(), '.orbit', 'graph.duckdb');
const QUACK_URL =
  process.env.CONTEXT_GRAPH_QUACK_URL ?? 'http://127.0.0.1:9494';
const QUACK_TOKEN = process.env.QUACK_TOKEN ?? 'sre-demo-quack-token';

let orbitMtimeBeforeMs: number | null = null;
let repo: DuckDBQuackGraphRepository;

function quackAttachUri(): string {
  const trimmed = QUACK_URL.replace(/^https?:\/\//, '').replace(/^quack:\/\//, '');
  return `quack://${trimmed}`;
}

async function withQuackConnection<T>(
  fn: (connection: Awaited<ReturnType<DuckDBInstance['connect']>>) => Promise<T>,
): Promise<T> {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  const token = QUACK_TOKEN.replaceAll("'", "''");
  const attach = quackAttachUri().replaceAll("'", "''");
  await connection.run(
    `ATTACH '${attach}' AS ctx (TYPE quack, TOKEN '${token}', DISABLE_SSL true)`,
  );
  await connection.run('USE ctx');
  try {
    return await fn(connection);
  } finally {
    connection.closeSync();
  }
}

describe('context-graph (Wave 2A)', () => {
  before(() => {
    if (existsSync(HOST_ORBIT_PATH)) {
      orbitMtimeBeforeMs = statSync(HOST_ORBIT_PATH).mtimeMs;
    } else {
      orbitMtimeBeforeMs = null;
    }
    repo = createDuckDBQuackGraphRepository({
      quackUrl: QUACK_URL,
      token: QUACK_TOKEN,
    });
  });

  after(async () => {
    await repo.close();
  });

  it('diff_orbit_symbol: MAX_POOL_SIZE 40 vs 80 across sha_417 and sha_418', async () => {
    const envelope = await repo.diff_orbit_symbol_across_commits({
      intent: 'test pool size regression',
      symbol_fqn: 'src/db/pool.ts::MAX_POOL_SIZE',
      file_path: 'src/db/pool.ts',
      from_commit: 'sha_417',
      to_commit: 'sha_418',
    });
    assert.match(envelope.data.from_excerpt, /40/);
    assert.match(envelope.data.to_excerpt, /80/);
    assert.equal(envelope.truncated, false);
    assert.ok(envelope.graph_query_ms >= 0);
  });

  it('lookupMaxPoolSize helper returns 40 and 80', async () => {
    const healthy = await repo.lookupMaxPoolSize('sha_417');
    const regressed = await repo.lookupMaxPoolSize('sha_418');
    assert.equal(healthy.data, 40);
    assert.equal(regressed.data, 80);
  });

  it('cross-schema natural-key integrity (zero violations)', async () => {
    await withQuackConnection(async (conn) => {
      const sql = `
        SELECT COUNT(*) AS violation_count
        FROM (
          SELECT node_id FROM ops.graph_nodes n
          WHERE n.repo_slug IS NOT NULL AND n.commit_sha IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM orbit._orbit_manifest m
              WHERE m.repo_slug = n.repo_slug AND m.commit_sha = n.commit_sha
            )
          UNION ALL
          SELECT node_id FROM ops.graph_nodes n
          WHERE n.symbol_fqn IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM orbit.gl_definition d
              WHERE d.repo_slug = n.repo_slug AND d.commit_sha = n.commit_sha
                AND d.fqn = n.symbol_fqn
            )
        ) v`;
      const reader = await conn.runAndReadAll(sql);
      await reader.readAll();
      const rows = reader.getRowObjects();
      assert.equal(Number(rows[0]?.violation_count), 0);
    });
  });

  it('recursive walk terminates on cyclic DEPENDS_ON edges (depth < 3)', async () => {
    const walk = await repo.walkDependencies('test:cycle-a', 2);
    assert.ok(walk.data.length <= 50);
    assert.ok(walk.data.includes('test:cycle-a'));
    assert.ok(walk.data.includes('test:cycle-b'));
    assert.equal(walk.data.length, 2);
  });

  it('readonly server rejects writes over Quack', async () => {
    await withQuackConnection(async (conn) => {
      await assert.rejects(
        () =>
          conn.run(`INSERT INTO ops.graph_nodes VALUES (
          'hack:node', 'Service', 'kubernetes', 'x', 'x',
          NULL, NULL, NULL, NULL, now(), '{}'::JSON)`),
        /read|permission|constraint|not allowed|denied/i,
      );
    });
  });

  it('query_ci_pipeline_run exposes MOCK_DB=true on pipeline 8812', async () => {
    const envelope = await repo.query_ci_pipeline_run({
      intent: 'ci env flags',
      pipeline_node_id: 'ci:gitlab:8812',
    });
    assert.equal(envelope.data.jobs.length, 1);
    assert.equal(envelope.data.jobs[0]?.env_flags.MOCK_DB, 'true');
  });

  it('host ~/.orbit/graph.duckdb mtime unchanged', () => {
    if (orbitMtimeBeforeMs == null) {
      assert.ok(!existsSync(HOST_ORBIT_PATH));
      return;
    }
    const after = statSync(HOST_ORBIT_PATH).mtimeMs;
    assert.equal(after, orbitMtimeBeforeMs);
  });
});
