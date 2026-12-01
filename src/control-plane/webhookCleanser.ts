import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { Environment } from '@marcbachmann/cel-js';
import { CloudEvent } from 'cloudevents';

import type { IngestWebhookRequest, IngestWebhookResult } from '../contracts/ports.ts';
import type { CloudEventNormalizedData, PolicyManifest } from '../contracts/schemas.ts';
import { CloudEventNormalizedDataSchema } from '../contracts/schemas.ts';
import type { ScenarioPackRegistry } from './scenarioPackLoader.ts';

const DEDUP_MAX = 5000;
const QUARANTINE_MAX = 1000;
const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

const scrubKeys = new Set([
  'token',
  'password',
  'authorization',
  'api_key',
  'secret',
]);

const scrubPattern = /(bearer\s+[a-z0-9._-]+|api[_-]?key[=:]\s*\S+)/gi;

function scrubValue(input: unknown): unknown {
  if (input === null || typeof input !== 'object') {
    if (typeof input === 'string') return input.replace(scrubPattern, '[REDACTED]');
    return input;
  }
  if (Array.isArray(input)) return input.map((item) => scrubValue(item));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (scrubKeys.has(key.toLowerCase())) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = scrubValue(value);
    }
  }
  return out;
}

const MIB = 1024 * 1024;

/** Kubernetes ParseQuantity, then integer mebibytes. No suffix is bytes. */
export function parseQuantityMi(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|m|k|K|M|G)?$/.exec(value.trim());
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = match[2] ?? '';
  const bytes =
    suffix === 'Ki' ? base * 1024
    : suffix === 'Mi' ? base * MIB
    : suffix === 'Gi' ? base * 1024 * MIB
    : suffix === 'Ti' ? base * 1024 * 1024 * MIB
    : suffix === 'm' ? base / 1000
    : suffix === 'k' || suffix === 'K' ? base * 1000
    : suffix === 'M' ? base * 1_000_000
    : suffix === 'G' ? base * 1_000_000_000
    : base;
  return Math.round(bytes / MIB);
}

export function migrateWebhookSqlite(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(runs)').all() as Array<{ name: string }>;
  if (!columns.some((row) => row.name === 'generation_id')) {
    db.exec('ALTER TABLE runs ADD COLUMN generation_id TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ingest_dedup (
      source TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      received_at TEXT NOT NULL,
      PRIMARY KEY (source, delivery_id)
    );
    CREATE TABLE IF NOT EXISTS ingest_quarantine (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      received_at TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      detail TEXT NOT NULL
    );
  `);
}

function evictDedup(db: DatabaseSync, nowIso: string): void {
  const cutoff = new Date(Date.parse(nowIso) - DEDUP_TTL_MS).toISOString();
  db.prepare('DELETE FROM ingest_dedup WHERE received_at < ?').run(cutoff);
  const count = (db.prepare('SELECT COUNT(*) AS c FROM ingest_dedup').get() as { c: number }).c;
  if (count > DEDUP_MAX) {
    db.prepare(
      `DELETE FROM ingest_dedup WHERE rowid IN (
        SELECT rowid FROM ingest_dedup ORDER BY received_at ASC LIMIT ?
      )`,
    ).run(count - DEDUP_MAX);
  }
}

function evictQuarantine(db: DatabaseSync): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM ingest_quarantine').get() as { c: number }).c;
  if (count > QUARANTINE_MAX) {
    db.prepare(
      `DELETE FROM ingest_quarantine WHERE id IN (
        SELECT id FROM ingest_quarantine ORDER BY received_at ASC LIMIT ?
      )`,
    ).run(count - QUARANTINE_MAX);
  }
}

export class WebhookCleanser {
  private readonly ingestEnv = new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
  });

  private readonly registry: ScenarioPackRegistry;
  private readonly sqlitePath: string;

  constructor(registry: ScenarioPackRegistry, sqlitePath: string) {
    this.registry = registry;
    this.sqlitePath = sqlitePath;
    const db = new DatabaseSync(this.sqlitePath);
    migrateWebhookSqlite(db);
    db.close();
  }

  private openDb(): DatabaseSync {
    const db = new DatabaseSync(this.sqlitePath);
    migrateWebhookSqlite(db);
    return db;
  }

  private findMapping(source: string, policies: Iterable<PolicyManifest>) {
    for (const policy of policies) {
      for (const mapping of policy.spec.ingestMappings ?? []) {
        if (mapping.source === source) return mapping;
      }
    }
    return null;
  }

  ingestEvent(request: IngestWebhookRequest): IngestWebhookResult {
    const db = this.openDb();
    const now = new Date().toISOString();
    try {
      evictDedup(db, now);
      const dup = db.prepare(
        'SELECT 1 FROM ingest_dedup WHERE source = ? AND delivery_id = ?',
      ).get(request.source, request.delivery_id);
      if (dup) return { status: 'duplicate' };

      const scrubbed = scrubValue(request.body) as Record<string, unknown>;
      const mapping = this.findMapping(request.source, this.registry.policies.values());
      if (!mapping) {
        db.prepare(
          'INSERT INTO ingest_quarantine (source, received_at, reason_code, detail) VALUES (?, ?, ?, ?)',
        ).run(request.source, now, 'MAPPING_NOT_FOUND', request.source);
        evictQuarantine(db);
        return { status: 'quarantine', reason_code: 'MAPPING_NOT_FOUND' };
      }

      const raw = { raw: scrubbed };
      const projected: Record<string, unknown> = {};
      for (const [field, expr] of Object.entries(mapping.cel)) {
        try {
          projected[field] = this.ingestEnv.evaluate(expr, raw);
        } catch {
          db.prepare(
            'INSERT INTO ingest_quarantine (source, received_at, reason_code, detail) VALUES (?, ?, ?, ?)',
          ).run(request.source, now, 'CEL_REJECTED', field);
          evictQuarantine(db);
          return { status: 'quarantine', reason_code: 'CEL_REJECTED' };
        }
        if (field.endsWith('_quantity') && typeof projected[field] === 'string') {
          const parsed = parseQuantityMi(projected[field] as string);
          if (parsed === null) {
            db.prepare(
              'INSERT INTO ingest_quarantine (source, received_at, reason_code, detail) VALUES (?, ?, ?, ?)',
            ).run(request.source, now, 'UNIT_SUFFIX_REJECTED', String(projected[field]));
            evictQuarantine(db);
            return { status: 'quarantine', reason_code: 'UNIT_SUFFIX_REJECTED' };
          }
          projected[field] = parsed;
        }
      }

      const data = CloudEventNormalizedDataSchema.parse({
        eventKind: mapping.eventKind,
        aliases: Array.isArray(projected.aliases) ? projected.aliases : [],
        edges: Array.isArray(projected.edges) ? projected.edges : [],
        attributes: typeof projected.attributes === 'object' && projected.attributes !== null
          ? projected.attributes as Record<string, unknown>
          : projected,
      });

      const event = new CloudEvent<CloudEventNormalizedData>({
        specversion: '1.0',
        id: request.delivery_id,
        source: request.source,
        type: mapping.eventKind,
        time: typeof projected.time === 'string' ? projected.time : now,
        subject: typeof projected.subject === 'string' ? projected.subject : request.source,
        datacontenttype: 'application/json',
        data,
      });
      if (event.specversion !== '1.0' || !event.id || !event.type) {
        return { status: 'quarantine', reason_code: 'CLOUDEVENT_INVALID' };
      }

      db.prepare(
        'INSERT INTO ingest_dedup (source, delivery_id, received_at) VALUES (?, ?, ?)',
      ).run(request.source, request.delivery_id, now);
      const payloadHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
      void payloadHash;
      return { status: 'staged' };
    } finally {
      db.close();
    }
  }

  listQuarantined(): Array<{ id: number; source: string; received_at: string; reason_code: string; detail: string }> {
    const db = this.openDb();
    try {
      return db.prepare(
        'SELECT id, source, received_at, reason_code, detail FROM ingest_quarantine ORDER BY id DESC',
      ).all() as Array<{ id: number; source: string; received_at: string; reason_code: string; detail: string }>;
    } finally {
      db.close();
    }
  }
}
