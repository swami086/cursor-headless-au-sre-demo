import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';

import { Firestore, type Transaction } from '@google-cloud/firestore';

import type {
  AtomicActuationCheckRequest,
  AtomicActuationCheckResult,
  RedButtonCommand,
} from '../contracts/ports.ts';
import {
  ControlRedButtonEventSchema,
  RedButtonStateSchema,
  SreStreamEventSchema,
  type RedButtonState,
  type SreStreamEvent,
} from '../contracts/schemas.ts';
import { ACTIVE_APPLY_PHASES } from '../contracts/literals.ts';

export const RUN_RETENTION_LIMIT = 50;
export const WEBSOCKET_TICKET_TTL_MS = 60_000;
export const DEFAULT_SQLITE_PATH = './data/runtime_state.sqlite';

const KILL_ID = 'global';
const OPEN_SAGA_PHASES = new Set<string>(ACTIVE_APPLY_PHASES);

function latestPhase(events: readonly { event?: string; to_phase?: string }[]): string | null {
  let phase: string | null = null;
  for (const event of events) {
    if (event.event === 'stage_changed' && typeof event.to_phase === 'string') phase = event.to_phase;
  }
  return phase;
}

function sagaIsOpen(phase: string | null): boolean {
  return phase != null && OPEN_SAGA_PHASES.has(phase);
}

function generationTag(generationId: string): string {
  return generationId.startsWith('gen_') ? generationId.slice('gen_'.length) : generationId;
}

const TABLE = {
  threads: 'threads',
  thread_messages: 'thread_messages',
  thread_kv: 'thread_kv',
  incident_events: 'incident_events',
  websocket_tickets: 'websocket_tickets',
  kill_switch: 'kill_switch',
  runs: 'runs',
} as const;

export const THREAD_STATUSES = ['running', 'failed', 'parked', 'stopped'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export interface ThreadRecord {
  thread_id: string;
  run_id: string;
  status: ThreadStatus;
  created_at?: string;
  updated_at?: string;
}

export interface ThreadMessageRecord {
  message_id: string;
  thread_id: string;
  run_id: string;
  role: string;
  body: string;
  created_at?: string;
}

export type TicketRedeemResult =
  | { readonly ok: true; readonly run_id: string; readonly thread_id: string }
  | { readonly ok: false; readonly reason: 'missing' | 'used' | 'expired' };

export type ActuationCheckInput =
  | AtomicActuationCheckRequest
  | {
      readonly run_id: string;
      readonly proposalHash: string;
      readonly expectedGeneration: number;
      readonly contextSnapshotHash: string;
    };

export interface RuntimeStateStore {
  readonly driver: 'sqlite' | 'firestore';
  close(): Promise<void>;
  reconcileExecutionLost(): Promise<number>;
  tripRedButton(command: RedButtonCommand): Promise<RedButtonState>;
  resetRedButton(command: RedButtonCommand): Promise<RedButtonState>;
  getRedButtonState(): Promise<RedButtonState>;
  ensureRun(runId: string): Promise<void>;
  bindRunGeneration(runId: string, generationId: string): Promise<void>;
  listOpenSagaGenerationTags(): Promise<readonly string[]>;
  listRunIds(): Promise<readonly string[]>;
  upsertThread(row: ThreadRecord): Promise<void>;
  getThread(threadId: string): Promise<ThreadRecord | null>;
  appendMessage(row: ThreadMessageRecord): Promise<void>;
  listMessages(threadId: string): Promise<readonly ThreadMessageRecord[]>;
  setKv(threadId: string, key: string, value: string, runId: string): Promise<void>;
  getKv(threadId: string, key: string): Promise<string | null>;
  appendIncidentEvent(event: SreStreamEvent): Promise<void>;
  listIncidentEvents(runId: string): Promise<readonly SreStreamEvent[]>;
  bindRunProposal(input: {
    run_id: string;
    proposal_hash: string;
    context_snapshot_hash: string;
  }): Promise<void>;
  issueWebsocketTicket(input: {
    run_id: string;
    thread_id: string;
  }): Promise<{ ticket: string; expires_at: string }>;
  redeemWebsocketTicket(ticket: string): Promise<TicketRedeemResult>;
  runAtomicActuationCheck(
    input: ActuationCheckInput,
    pendingEvents?: readonly SreStreamEvent[],
  ): Promise<AtomicActuationCheckResult>;
}

export interface OpenRuntimeStateStoreOptions {
  readonly driver?: 'sqlite' | 'firestore';
  readonly sqlitePath?: string;
  readonly firestore?: Firestore;
  readonly now?: () => Date;
}


function initialKill(): RedButtonState {
  return RedButtonStateSchema.parse({
    status: 'ARMED',
    red_button_generation: 0,
    actor: '',
    reason: '',
    updated_at: '1970-01-01T00:00:00.000Z',
  });
}

function nextKillState(
  current: RedButtonState,
  action: 'trip' | 'reset',
  command: RedButtonCommand,
  updatedAt: string,
): RedButtonState {
  return RedButtonStateSchema.parse({
    status: action === 'trip' ? 'TRIPPED' : 'ARMED',
    red_button_generation: current.red_button_generation + 1,
    actor: command.actor,
    reason: command.reason,
    updated_at: updatedAt,
  });
}

function assertThreadStatus(status: string): ThreadStatus {
  if (
    status === 'running'
    || status === 'failed'
    || status === 'parked'
    || status === 'stopped'
  ) {
    return status;
  }
  throw new Error(`unknown thread status ${status}`);
}

export function normalizeActuationCheck(input: ActuationCheckInput): AtomicActuationCheckRequest {
  if (
    'proposal_hash' in input
    && 'expected_red_button_generation' in input
    && 'context_snapshot_hash' in input
  ) {
    return {
      run_id: input.run_id,
      proposal_hash: input.proposal_hash,
      expected_red_button_generation: input.expected_red_button_generation,
      context_snapshot_hash: input.context_snapshot_hash,
    };
  }
  if (
    'proposalHash' in input
    && 'expectedGeneration' in input
    && 'contextSnapshotHash' in input
  ) {
    return {
      run_id: input.run_id,
      proposal_hash: input.proposalHash,
      expected_red_button_generation: input.expectedGeneration,
      context_snapshot_hash: input.contextSnapshotHash,
    };
  }
  throw new Error('actuation check is missing proposal hash, generation, or snapshot hash');
}

export function decideActuation(input: {
  kill: RedButtonState;
  stored_proposal_hash: string | null;
  stored_context_snapshot_hash: string | null;
  request: AtomicActuationCheckRequest;
}): AtomicActuationCheckResult {
  const base = {
    red_button_generation: input.kill.red_button_generation,
    context_snapshot_hash: input.stored_context_snapshot_hash ?? input.request.context_snapshot_hash,
    proposal_hash: input.request.proposal_hash,
  };
  if (
    input.kill.status === 'TRIPPED'
    || input.kill.red_button_generation !== input.request.expected_red_button_generation
  ) {
    return { outcome: 'STOPPED_KILL_SWITCH', ...base };
  }
  if (
    input.stored_proposal_hash === null
    || input.stored_proposal_hash !== input.request.proposal_hash
  ) {
    return { outcome: 'PROPOSAL_HASH_MISMATCH', ...base };
  }
  if (
    input.stored_context_snapshot_hash === null
    || input.stored_context_snapshot_hash !== input.request.context_snapshot_hash
  ) {
    return { outcome: 'STOPPED_KILL_SWITCH', ...base };
  }
  return { outcome: 'clean', ...base };
}

function sqlNumber(row: Record<string, SQLOutputValue>, key: string): number {
  const value = row[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  throw new Error(`sqlite column ${key} is not a number`);
}

function sqlString(row: Record<string, SQLOutputValue>, key: string): string {
  const value = row[key];
  if (typeof value === 'string') return value;
  throw new Error(`sqlite column ${key} is not a string`);
}

function sqlStringOrNull(row: Record<string, SQLOutputValue>, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return null;
}

function changeCount(changes: number | bigint): number {
  return typeof changes === 'bigint' ? Number(changes) : changes;
}

function docId(...parts: readonly string[]): string {
  return parts.map((part) => encodeURIComponent(part)).join('__');
}

function asRecord(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('missing firestore document');
  }
  return data as Record<string, unknown>;
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  throw new Error('expected number');
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  throw new Error('expected string');
}

function asNullableString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  return null;
}

function killFromRecord(data: Record<string, unknown> | undefined): RedButtonState {
  if (!data) return initialKill();
  return RedButtonStateSchema.parse({
    status: data['status'],
    red_button_generation: data['red_button_generation'],
    actor: data['actor'],
    reason: data['reason'],
    updated_at: data['updated_at'],
  });
}

function validatePending(
  request: AtomicActuationCheckRequest,
  pendingEvents: readonly SreStreamEvent[],
): readonly SreStreamEvent[] {
  return pendingEvents.map((event) => {
    const parsed = SreStreamEventSchema.parse(event);
    if (parsed.run_id !== request.run_id) {
      throw new Error('pending event run_id does not match actuation run_id');
    }
    return parsed;
  });
}

class SqliteRuntimeStateStore implements RuntimeStateStore {
  readonly driver = 'sqlite' as const;
  private readonly db: DatabaseSync;
  private readonly clock: () => Date;
  private readonly pendingGeneration = new Map<string, string>();

  constructor(sqlitePath: string, now: () => Date) {
    mkdirSync(dirname(sqlitePath), { recursive: true });
    this.db = new DatabaseSync(sqlitePath);
    this.clock = now;
    this.runSql('PRAGMA busy_timeout = 5000');
    this.migrate();
  }

  async close(): Promise<void> {
    if (this.db.isOpen) this.db.close();
  }

  async reconcileExecutionLost(): Promise<number> {
    return this.inTransaction(() => {
      const result = this.db.prepare(
        `UPDATE ${TABLE.threads} SET status = 'failed', updated_at = ? WHERE status = 'running'`,
      ).run(this.iso());
      return changeCount(result.changes);
    });
  }

  async tripRedButton(command: RedButtonCommand): Promise<RedButtonState> {
    return this.inTransaction(() => this.applyKill('trip', command));
  }

  async resetRedButton(command: RedButtonCommand): Promise<RedButtonState> {
    return this.inTransaction(() => this.applyKill('reset', command));
  }

  async getRedButtonState(): Promise<RedButtonState> {
    return this.inTransaction(() => this.readKill());
  }

  async ensureRun(runId: string): Promise<void> {
    this.inTransaction(() => {
      this.insertRunIfMissing(runId);
    });
  }

  async bindRunGeneration(runId: string, generationId: string): Promise<void> {
    this.pendingGeneration.set(runId, generationId);
    this.inTransaction(() => {
      this.insertRunIfMissing(runId);
      this.db.prepare(
        `UPDATE ${TABLE.runs} SET generation_id = ? WHERE run_id = ? AND generation_id IS NULL`,
      ).run(generationId, runId);
    });
  }

  async listOpenSagaGenerationTags(): Promise<readonly string[]> {
    const tags = new Set<string>();
    const runs = this.db.prepare(`SELECT run_id, generation_id FROM ${TABLE.runs}`).all();
    for (const row of runs) {
      const generationId = sqlStringOrNull(row, 'generation_id');
      if (!generationId) continue;
      const events = this.db.prepare(
        `SELECT event_json FROM ${TABLE.incident_events} WHERE run_id = ? ORDER BY seq ASC`,
      ).all(sqlString(row, 'run_id'));
      const parsed = events.map((event) => JSON.parse(sqlString(event, 'event_json')) as {
        event?: string;
        to_phase?: string;
      });
      if (sagaIsOpen(latestPhase(parsed))) tags.add(generationTag(generationId));
    }
    return [...tags];
  }

  async listRunIds(): Promise<readonly string[]> {
    const rows = this.db.prepare(
      `SELECT run_id FROM ${TABLE.runs} ORDER BY created_seq ASC`,
    ).all();
    return rows.map((row) => sqlString(row, 'run_id'));
  }

  async upsertThread(row: ThreadRecord): Promise<void> {
    this.inTransaction(() => {
      this.insertRunIfMissing(row.run_id);
      const now = this.iso();
      this.db.prepare(
        `INSERT INTO ${TABLE.threads} (thread_id, run_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           run_id = excluded.run_id,
           status = excluded.status,
           updated_at = excluded.updated_at`,
      ).run(
        row.thread_id,
        row.run_id,
        assertThreadStatus(row.status),
        row.created_at ?? now,
        row.updated_at ?? now,
      );
    });
  }

  async getThread(threadId: string): Promise<ThreadRecord | null> {
    const row = this.db.prepare(
      `SELECT thread_id, run_id, status, created_at, updated_at FROM ${TABLE.threads} WHERE thread_id = ?`,
    ).get(threadId);
    if (!row) return null;
    return {
      thread_id: sqlString(row, 'thread_id'),
      run_id: sqlString(row, 'run_id'),
      status: assertThreadStatus(sqlString(row, 'status')),
      created_at: sqlString(row, 'created_at'),
      updated_at: sqlString(row, 'updated_at'),
    };
  }

  async appendMessage(row: ThreadMessageRecord): Promise<void> {
    this.inTransaction(() => {
      this.insertRunIfMissing(row.run_id);
      this.db.prepare(
        `INSERT INTO ${TABLE.thread_messages} (message_id, thread_id, run_id, role, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        row.message_id,
        row.thread_id,
        row.run_id,
        row.role,
        row.body,
        row.created_at ?? this.iso(),
      );
    });
  }

  async listMessages(threadId: string): Promise<readonly ThreadMessageRecord[]> {
    const rows = this.db.prepare(
      `SELECT message_id, thread_id, run_id, role, body, created_at
       FROM ${TABLE.thread_messages} WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC`,
    ).all(threadId);
    return rows.map((row) => ({
      message_id: sqlString(row, 'message_id'),
      thread_id: sqlString(row, 'thread_id'),
      run_id: sqlString(row, 'run_id'),
      role: sqlString(row, 'role'),
      body: sqlString(row, 'body'),
      created_at: sqlString(row, 'created_at'),
    }));
  }

  async setKv(threadId: string, key: string, value: string, runId: string): Promise<void> {
    this.inTransaction(() => {
      this.insertRunIfMissing(runId);
      this.db.prepare(
        `INSERT INTO ${TABLE.thread_kv} (thread_id, key, run_id, value)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id, key) DO UPDATE SET
           run_id = excluded.run_id,
           value = excluded.value`,
      ).run(threadId, key, runId, value);
    });
  }

  async getKv(threadId: string, key: string): Promise<string | null> {
    const row = this.db.prepare(
      `SELECT value FROM ${TABLE.thread_kv} WHERE thread_id = ? AND key = ?`,
    ).get(threadId, key);
    if (!row) return null;
    return sqlString(row, 'value');
  }

  async appendIncidentEvent(event: SreStreamEvent): Promise<void> {
    const parsed = SreStreamEventSchema.parse(event);
    this.inTransaction(() => {
      this.insertRunIfMissing(parsed.run_id);
      this.insertEvent(parsed);
    });
  }

  async listIncidentEvents(runId: string): Promise<readonly SreStreamEvent[]> {
    const rows = this.db.prepare(
      `SELECT event_json FROM ${TABLE.incident_events} WHERE run_id = ? ORDER BY seq ASC`,
    ).all(runId);
    return rows.map((row) => SreStreamEventSchema.parse(JSON.parse(sqlString(row, 'event_json'))));
  }

  async bindRunProposal(input: {
    run_id: string;
    proposal_hash: string;
    context_snapshot_hash: string;
  }): Promise<void> {
    this.inTransaction(() => {
      this.insertRunIfMissing(input.run_id);
      this.db.prepare(
        `UPDATE ${TABLE.runs} SET proposal_hash = ?, context_snapshot_hash = ? WHERE run_id = ?`,
      ).run(input.proposal_hash, input.context_snapshot_hash, input.run_id);
    });
  }

  async issueWebsocketTicket(input: {
    run_id: string;
    thread_id: string;
  }): Promise<{ ticket: string; expires_at: string }> {
    return this.inTransaction(() => {
      this.insertRunIfMissing(input.run_id);
      const ticket = randomBytes(16).toString('hex');
      const expiresAtMs = this.nowMs() + WEBSOCKET_TICKET_TTL_MS;
      this.db.prepare(
        `INSERT INTO ${TABLE.websocket_tickets} (ticket, run_id, thread_id, expires_at_ms, used)
         VALUES (?, ?, ?, ?, 0)`,
      ).run(ticket, input.run_id, input.thread_id, expiresAtMs);
      return { ticket, expires_at: new Date(expiresAtMs).toISOString() };
    });
  }

  async redeemWebsocketTicket(ticket: string): Promise<TicketRedeemResult> {
    return this.inTransaction(() => {
      const row = this.db.prepare(
        `SELECT run_id, thread_id, expires_at_ms, used FROM ${TABLE.websocket_tickets} WHERE ticket = ?`,
      ).get(ticket);
      if (!row) return { ok: false, reason: 'missing' };
      if (sqlNumber(row, 'used') !== 0) return { ok: false, reason: 'used' };
      if (this.nowMs() >= sqlNumber(row, 'expires_at_ms')) return { ok: false, reason: 'expired' };
      this.db.prepare(`UPDATE ${TABLE.websocket_tickets} SET used = 1 WHERE ticket = ?`).run(ticket);
      return {
        ok: true,
        run_id: sqlString(row, 'run_id'),
        thread_id: sqlString(row, 'thread_id'),
      };
    });
  }

  async runAtomicActuationCheck(
    input: ActuationCheckInput,
    pendingEvents: readonly SreStreamEvent[] = [],
  ): Promise<AtomicActuationCheckResult> {
    const request = normalizeActuationCheck(input);
    const events = validatePending(request, pendingEvents);
    // Re-read generation, status, proposal hash, and snapshot under one lock.
    // Event rows insert only on the clean branch, before commit.
    return this.inTransaction(() => {
      const decision = decideActuation({
        kill: this.readKill(),
        ...this.readBinding(request.run_id),
        request,
      });
      if (decision.outcome === 'clean') {
        for (const event of events) this.insertEvent(event);
      }
      return decision;
    });
  }

  private applyKill(action: 'trip' | 'reset', command: RedButtonCommand): RedButtonState {
    const next = nextKillState(this.readKill(), action, command, this.iso());
    this.writeKill(next);
    if (command.run_id) {
      this.insertRunIfMissing(command.run_id);
      this.insertEvent(ControlRedButtonEventSchema.parse({
        event: 'control_red_button',
        run_id: command.run_id,
        at: next.updated_at,
        seq: this.nextSeq(command.run_id),
        action,
        state: next,
      }));
    }
    return next;
  }

  private readBinding(runId: string): {
    stored_proposal_hash: string | null;
    stored_context_snapshot_hash: string | null;
  } {
    const row = this.db.prepare(
      `SELECT proposal_hash, context_snapshot_hash FROM ${TABLE.runs} WHERE run_id = ?`,
    ).get(runId);
    if (!row) {
      return { stored_proposal_hash: null, stored_context_snapshot_hash: null };
    }
    return {
      stored_proposal_hash: sqlStringOrNull(row, 'proposal_hash'),
      stored_context_snapshot_hash: sqlStringOrNull(row, 'context_snapshot_hash'),
    };
  }

  private insertEvent(event: SreStreamEvent): void {
    const parsed = SreStreamEventSchema.parse(event);
    this.db.prepare(
      `INSERT INTO ${TABLE.incident_events} (run_id, seq, event_json, created_at) VALUES (?, ?, ?, ?)`,
    ).run(parsed.run_id, parsed.seq, JSON.stringify(parsed), parsed.at);
  }

  private nextSeq(runId: string): number {
    const row = this.db.prepare(
      `SELECT COALESCE(MAX(seq), -1) + 1 AS seq FROM ${TABLE.incident_events} WHERE run_id = ?`,
    ).get(runId);
    if (!row) return 0;
    return sqlNumber(row, 'seq');
  }

  private insertRunIfMissing(runId: string): void {
    const existing = this.db.prepare(
      `SELECT run_id FROM ${TABLE.runs} WHERE run_id = ?`,
    ).get(runId);
    if (!existing) {
      const seqRow = this.db.prepare(
        `SELECT COALESCE(MAX(created_seq), 0) + 1 AS seq FROM ${TABLE.runs}`,
      ).get();
      const seq = seqRow ? sqlNumber(seqRow, 'seq') : 1;
      this.db.prepare(
        `INSERT INTO ${TABLE.runs} (run_id, created_seq, created_at, proposal_hash, context_snapshot_hash, generation_id)
         VALUES (?, ?, ?, NULL, NULL, ?)`,
      ).run(runId, seq, this.iso(), this.pendingGeneration.get(runId) ?? null);
    }
    this.pruneRuns();
  }

  private pruneRuns(): void {
    const stale = this.db.prepare(
      `SELECT run_id FROM ${TABLE.runs}
       WHERE run_id NOT IN (
         SELECT run_id FROM ${TABLE.runs} ORDER BY created_seq DESC LIMIT ?
       )`,
    ).all(RUN_RETENTION_LIMIT);
    for (const row of stale) {
      const runId = sqlString(row, 'run_id');
      if (this.sagaOpen(runId)) continue;
      this.deleteRun(runId);
    }
  }

  private sagaOpen(runId: string): boolean {
    const events = this.db.prepare(
      `SELECT event_json FROM ${TABLE.incident_events} WHERE run_id = ? ORDER BY seq ASC`,
    ).all(runId);
    const parsed = events.map((event) => JSON.parse(sqlString(event, 'event_json')) as {
      event?: string;
      to_phase?: string;
    });
    return sagaIsOpen(latestPhase(parsed));
  }

  private deleteRun(runId: string): void {
    const threads = this.db.prepare(
      `SELECT thread_id FROM ${TABLE.threads} WHERE run_id = ?`,
    ).all(runId);
    for (const row of threads) {
      this.db.prepare(`DELETE FROM ${TABLE.thread_kv} WHERE thread_id = ?`).run(sqlString(row, 'thread_id'));
    }
    this.db.prepare(`DELETE FROM ${TABLE.thread_messages} WHERE run_id = ?`).run(runId);
    this.db.prepare(`DELETE FROM ${TABLE.threads} WHERE run_id = ?`).run(runId);
    this.db.prepare(`DELETE FROM ${TABLE.incident_events} WHERE run_id = ?`).run(runId);
    this.db.prepare(`DELETE FROM ${TABLE.websocket_tickets} WHERE run_id = ?`).run(runId);
    this.db.prepare(`DELETE FROM ${TABLE.runs} WHERE run_id = ?`).run(runId);
  }

  private readKill(): RedButtonState {
    const row = this.db.prepare(
      `SELECT red_button_generation, status, actor, reason, updated_at
       FROM ${TABLE.kill_switch} WHERE id = ?`,
    ).get(KILL_ID);
    if (!row) return initialKill();
    const generation = row['red_button_generation'];
    return RedButtonStateSchema.parse({
      status: row['status'],
      red_button_generation: typeof generation === 'bigint' ? Number(generation) : generation,
      actor: row['actor'],
      reason: row['reason'],
      updated_at: row['updated_at'],
    });
  }

  private writeKill(state: RedButtonState): void {
    this.db.prepare(
      `INSERT INTO ${TABLE.kill_switch} (id, red_button_generation, status, actor, reason, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         red_button_generation = excluded.red_button_generation,
         status = excluded.status,
         actor = excluded.actor,
         reason = excluded.reason,
         updated_at = excluded.updated_at`,
    ).run(KILL_ID, state.red_button_generation, state.status, state.actor, state.reason, state.updated_at);
  }

  private migrate(): void {
    this.runSql(`
      CREATE TABLE IF NOT EXISTS ${TABLE.threads} (
        thread_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.thread_messages} (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        role TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.thread_kv} (
        thread_id TEXT NOT NULL,
        key TEXT NOT NULL,
        run_id TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (thread_id, key)
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.incident_events} (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.websocket_tickets} (
        ticket TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        used INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.kill_switch} (
        id TEXT PRIMARY KEY,
        red_button_generation INTEGER NOT NULL,
        status TEXT NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${TABLE.runs} (
        run_id TEXT PRIMARY KEY,
        created_seq INTEGER NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        proposal_hash TEXT,
        context_snapshot_hash TEXT
      );
    `);
    const runColumns = this.db.prepare(`PRAGMA table_info(${TABLE.runs})`).all() as Array<{ name: string }>;
    if (!runColumns.some((column) => column.name === 'generation_id')) {
      this.runSql(`ALTER TABLE ${TABLE.runs} ADD COLUMN generation_id TEXT`);
    }
    this.db.prepare(
      `INSERT INTO ${TABLE.kill_switch} (id, red_button_generation, status, actor, reason, updated_at)
       VALUES (?, 0, 'ARMED', '', '', ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(KILL_ID, this.iso());
  }

  private inTransaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.runSql('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.runSql('COMMIT');
      return value;
    } catch (error) {
      try {
        if (this.db.isTransaction) this.runSql('ROLLBACK');
      } catch {
        // Keep the original failure.
      }
      throw error;
    }
  }

  private runSql(sql: string): void {
    const run = this.db.exec;
    run.call(this.db, sql);
  }

  private iso(): string {
    return this.clock().toISOString();
  }

  private nowMs(): number {
    return this.clock().getTime();
  }
}

class FirestoreRuntimeStateStore implements RuntimeStateStore {
  readonly driver = 'firestore' as const;
  private readonly db: Firestore;
  private readonly ownsClient: boolean;
  private readonly clock: () => Date;
  private readonly pendingGeneration = new Map<string, string>();

  constructor(db: Firestore, ownsClient: boolean, now: () => Date) {
    this.db = db;
    this.ownsClient = ownsClient;
    this.clock = now;
  }

  async close(): Promise<void> {
    if (this.ownsClient) await this.db.terminate();
  }

  async reconcileExecutionLost(): Promise<number> {
    const snap = await this.db.collection(TABLE.threads).where('status', '==', 'running').get();
    if (snap.empty) return 0;
    const updatedAt = this.iso();
    const batch = this.db.batch();
    for (const doc of snap.docs) batch.update(doc.ref, { status: 'failed', updated_at: updatedAt });
    await batch.commit();
    return snap.size;
  }

  async tripRedButton(command: RedButtonCommand): Promise<RedButtonState> {
    return this.applyKill('trip', command);
  }

  async resetRedButton(command: RedButtonCommand): Promise<RedButtonState> {
    return this.applyKill('reset', command);
  }

  async getRedButtonState(): Promise<RedButtonState> {
    const snap = await this.db.collection(TABLE.kill_switch).doc(KILL_ID).get();
    if (!snap.exists) return initialKill();
    return killFromRecord(asRecord(snap.data()));
  }

  async ensureRun(runId: string): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, runId);
    });
    await this.pruneRuns();
  }

  async bindRunGeneration(runId: string, generationId: string): Promise<void> {
    this.pendingGeneration.set(runId, generationId);
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, runId);
    });
  }

  async listOpenSagaGenerationTags(): Promise<readonly string[]> {
    const snap = await this.db.collection(TABLE.runs).get();
    const tags: string[] = [];
    for (const doc of snap.docs) {
      const data = asRecord(doc.data());
      const generationId = data['generation_id'];
      if (typeof generationId !== 'string' || generationId.length === 0) continue;
      if (await this.sagaOpen(asString(data['run_id']))) tags.push(generationTag(generationId));
    }
    return tags;
  }

  async listRunIds(): Promise<readonly string[]> {
    const snap = await this.db.collection(TABLE.runs).get();
    const rows = snap.docs.map((doc) => {
      const data = asRecord(doc.data());
      return { run_id: asString(data['run_id']), created_seq: asNumber(data['created_seq']) };
    });
    rows.sort((left, right) => left.created_seq - right.created_seq);
    return rows.map((row) => row.run_id);
  }

  async upsertThread(row: ThreadRecord): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, row.run_id);
      const now = this.iso();
      tx.set(this.db.collection(TABLE.threads).doc(encodeURIComponent(row.thread_id)), {
        thread_id: row.thread_id,
        run_id: row.run_id,
        status: assertThreadStatus(row.status),
        created_at: row.created_at ?? now,
        updated_at: row.updated_at ?? now,
      }, { merge: true });
    });
    await this.pruneRuns();
  }

  async getThread(threadId: string): Promise<ThreadRecord | null> {
    const snap = await this.db.collection(TABLE.threads).doc(encodeURIComponent(threadId)).get();
    if (!snap.exists) return null;
    const data = asRecord(snap.data());
    return {
      thread_id: asString(data['thread_id']),
      run_id: asString(data['run_id']),
      status: assertThreadStatus(asString(data['status'])),
      created_at: asString(data['created_at']),
      updated_at: asString(data['updated_at']),
    };
  }

  async appendMessage(row: ThreadMessageRecord): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, row.run_id);
      tx.set(this.db.collection(TABLE.thread_messages).doc(encodeURIComponent(row.message_id)), {
        message_id: row.message_id,
        thread_id: row.thread_id,
        run_id: row.run_id,
        role: row.role,
        body: row.body,
        created_at: row.created_at ?? this.iso(),
      });
    });
    await this.pruneRuns();
  }

  async listMessages(threadId: string): Promise<readonly ThreadMessageRecord[]> {
    const snap = await this.db.collection(TABLE.thread_messages).where('thread_id', '==', threadId).get();
    const rows = snap.docs.map((doc) => {
      const data = asRecord(doc.data());
      return {
        message_id: asString(data['message_id']),
        thread_id: asString(data['thread_id']),
        run_id: asString(data['run_id']),
        role: asString(data['role']),
        body: asString(data['body']),
        created_at: asString(data['created_at']),
      };
    });
    rows.sort((left, right) =>
      (left.created_at ?? '').localeCompare(right.created_at ?? '')
      || left.message_id.localeCompare(right.message_id),
    );
    return rows;
  }

  async setKv(threadId: string, key: string, value: string, runId: string): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, runId);
      tx.set(this.db.collection(TABLE.thread_kv).doc(docId(threadId, key)), {
        thread_id: threadId,
        key,
        run_id: runId,
        value,
      });
    });
    await this.pruneRuns();
  }

  async getKv(threadId: string, key: string): Promise<string | null> {
    const snap = await this.db.collection(TABLE.thread_kv).doc(docId(threadId, key)).get();
    if (!snap.exists) return null;
    return asString(asRecord(snap.data())['value']);
  }

  async appendIncidentEvent(event: SreStreamEvent): Promise<void> {
    const parsed = SreStreamEventSchema.parse(event);
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, parsed.run_id);
      tx.create(this.eventRef(parsed.run_id, parsed.seq), {
        run_id: parsed.run_id,
        seq: parsed.seq,
        event_json: JSON.stringify(parsed),
        created_at: parsed.at,
      });
    });
    await this.pruneRuns();
  }

  async listIncidentEvents(runId: string): Promise<readonly SreStreamEvent[]> {
    const snap = await this.db.collection(TABLE.incident_events).where('run_id', '==', runId).get();
    const rows = snap.docs.map((doc) => {
      const data = asRecord(doc.data());
      return { seq: asNumber(data['seq']), event: SreStreamEventSchema.parse(JSON.parse(asString(data['event_json']))) };
    });
    rows.sort((left, right) => left.seq - right.seq);
    return rows.map((row) => row.event);
  }

  async bindRunProposal(input: {
    run_id: string;
    proposal_hash: string;
    context_snapshot_hash: string;
  }): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, input.run_id);
      tx.set(this.runRef(input.run_id), {
        proposal_hash: input.proposal_hash,
        context_snapshot_hash: input.context_snapshot_hash,
      }, { merge: true });
    });
    await this.pruneRuns();
  }

  async issueWebsocketTicket(input: {
    run_id: string;
    thread_id: string;
  }): Promise<{ ticket: string; expires_at: string }> {
    const ticket = randomBytes(16).toString('hex');
    const expiresAtMs = this.nowMs() + WEBSOCKET_TICKET_TTL_MS;
    await this.db.runTransaction(async (tx) => {
      await this.ensureRunLocked(tx, input.run_id);
      tx.create(this.db.collection(TABLE.websocket_tickets).doc(ticket), {
        ticket,
        run_id: input.run_id,
        thread_id: input.thread_id,
        expires_at_ms: expiresAtMs,
        used: false,
      });
    });
    await this.pruneRuns();
    return { ticket, expires_at: new Date(expiresAtMs).toISOString() };
  }

  async redeemWebsocketTicket(ticket: string): Promise<TicketRedeemResult> {
    return this.db.runTransaction(async (tx) => {
      const ref = this.db.collection(TABLE.websocket_tickets).doc(ticket);
      const snap = await tx.get(ref);
      if (!snap.exists) return { ok: false, reason: 'missing' as const };
      const data = asRecord(snap.data());
      if (data['used'] === true) return { ok: false, reason: 'used' as const };
      if (this.nowMs() >= asNumber(data['expires_at_ms'])) {
        return { ok: false, reason: 'expired' as const };
      }
      tx.update(ref, { used: true });
      return {
        ok: true as const,
        run_id: asString(data['run_id']),
        thread_id: asString(data['thread_id']),
      };
    });
  }

  async runAtomicActuationCheck(
    input: ActuationCheckInput,
    pendingEvents: readonly SreStreamEvent[] = [],
  ): Promise<AtomicActuationCheckResult> {
    const request = normalizeActuationCheck(input);
    const events = validatePending(request, pendingEvents);
    return this.db.runTransaction(async (tx) => {
      const killSnap = await tx.get(this.db.collection(TABLE.kill_switch).doc(KILL_ID));
      const runSnap = await tx.get(this.runRef(request.run_id));
      const runData = runSnap.exists ? asRecord(runSnap.data()) : undefined;
      const decision = decideActuation({
        kill: killSnap.exists ? killFromRecord(asRecord(killSnap.data())) : initialKill(),
        stored_proposal_hash: asNullableString(runData?.['proposal_hash']),
        stored_context_snapshot_hash: asNullableString(runData?.['context_snapshot_hash']),
        request,
      });
      if (decision.outcome === 'clean') {
        for (const event of events) {
          tx.create(this.eventRef(event.run_id, event.seq), {
            run_id: event.run_id,
            seq: event.seq,
            event_json: JSON.stringify(event),
            created_at: event.at,
          });
        }
      }
      return decision;
    });
  }

  private async applyKill(action: 'trip' | 'reset', command: RedButtonCommand): Promise<RedButtonState> {
    const state = await this.db.runTransaction(async (tx) => {
      const killSnap = await tx.get(this.db.collection(TABLE.kill_switch).doc(KILL_ID));
      const current = killSnap.exists ? killFromRecord(asRecord(killSnap.data())) : initialKill();
      const next = nextKillState(current, action, command, this.iso());
      const runId = command.run_id;
      let createRun = false;
      let createdSeq = 1;
      let eventSeq = 0;
      if (runId) {
        const runSnap = await tx.get(this.runRef(runId));
        if (!runSnap.exists) {
          createRun = true;
          const latest = await tx.get(
            this.db.collection(TABLE.runs).orderBy('created_seq', 'desc').limit(1),
          );
          const newest = latest.docs[0];
          createdSeq = newest ? asNumber(asRecord(newest.data())['created_seq']) + 1 : 1;
        }
        const existing = await tx.get(
          this.db.collection(TABLE.incident_events).where('run_id', '==', runId),
        );
        for (const doc of existing.docs) {
          const seq = asNumber(asRecord(doc.data())['seq']);
          if (seq >= eventSeq) eventSeq = seq + 1;
        }
      }
      tx.set(this.db.collection(TABLE.kill_switch).doc(KILL_ID), { ...next });
      if (runId && createRun) {
        tx.set(this.runRef(runId), {
          run_id: runId,
          created_seq: createdSeq,
          created_at: this.iso(),
          proposal_hash: null,
          context_snapshot_hash: null,
        });
      }
      if (runId) {
        const event = ControlRedButtonEventSchema.parse({
          event: 'control_red_button',
          run_id: runId,
          at: next.updated_at,
          seq: eventSeq,
          action,
          state: next,
        });
        tx.create(this.eventRef(runId, event.seq), {
          run_id: event.run_id,
          seq: event.seq,
          event_json: JSON.stringify(event),
          created_at: event.at,
        });
      }
      return next;
    });
    await this.pruneRuns();
    return state;
  }

  private async ensureRunLocked(tx: Transaction, runId: string): Promise<void> {
    const ref = this.runRef(runId);
    const snap = await tx.get(ref);
    const pending = this.pendingGeneration.get(runId) ?? null;
    if (snap.exists) {
      const data = asRecord(snap.data());
      if (pending && typeof data['generation_id'] !== 'string') {
        tx.set(ref, { generation_id: pending }, { merge: true });
      }
      return;
    }
    const latest = await tx.get(
      this.db.collection(TABLE.runs).orderBy('created_seq', 'desc').limit(1),
    );
    const newest = latest.docs[0];
    const seq = newest ? asNumber(asRecord(newest.data())['created_seq']) + 1 : 1;
    tx.set(ref, {
      run_id: runId,
      created_seq: seq,
      created_at: this.iso(),
      proposal_hash: null,
      context_snapshot_hash: null,
      generation_id: pending,
    });
  }

  private async sagaOpen(runId: string): Promise<boolean> {
    const events = await this.db.collection(TABLE.incident_events).where('run_id', '==', runId).get();
    const parsed = events.docs.map((doc) => {
      const raw = asRecord(doc.data())['event_json'];
      return JSON.parse(typeof raw === 'string' ? raw : '{}') as {
        event?: string;
        to_phase?: string;
        seq?: number;
      };
    });
    parsed.sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
    return sagaIsOpen(latestPhase(parsed));
  }

  private async pruneRuns(): Promise<void> {
    const snap = await this.db.collection(TABLE.runs).orderBy('created_seq', 'desc').get();
    const stale = snap.docs.slice(RUN_RETENTION_LIMIT);
    for (const doc of stale) {
      const runId = asString(asRecord(doc.data())['run_id']);
      if (await this.sagaOpen(runId)) continue;
      await this.deleteRun(runId);
    }
  }

  private async deleteRun(runId: string): Promise<void> {
    const [threads, messages, kv, events, tickets] = await Promise.all([
      this.db.collection(TABLE.threads).where('run_id', '==', runId).get(),
      this.db.collection(TABLE.thread_messages).where('run_id', '==', runId).get(),
      this.db.collection(TABLE.thread_kv).where('run_id', '==', runId).get(),
      this.db.collection(TABLE.incident_events).where('run_id', '==', runId).get(),
      this.db.collection(TABLE.websocket_tickets).where('run_id', '==', runId).get(),
    ]);
    const batch = this.db.batch();
    for (const group of [threads, messages, kv, events, tickets]) {
      for (const doc of group.docs) batch.delete(doc.ref);
    }
    batch.delete(this.runRef(runId));
    await batch.commit();
  }

  private runRef(runId: string) {
    return this.db.collection(TABLE.runs).doc(encodeURIComponent(runId));
  }

  private eventRef(runId: string, seq: number) {
    return this.db.collection(TABLE.incident_events).doc(docId(runId, String(seq)));
  }

  private iso(): string {
    return this.clock().toISOString();
  }

  private nowMs(): number {
    return this.clock().getTime();
  }
}

export function openRuntimeStateStore(
  options: OpenRuntimeStateStoreOptions = {},
): RuntimeStateStore {
  const now = options.now ?? (() => new Date());
  const driver = options.driver
    ?? (process.env['RUNTIME_STATE_DRIVER'] === 'firestore' ? 'firestore' : 'sqlite');
  if (driver === 'firestore') {
    const ownsClient = !options.firestore;
    const db = options.firestore ?? new Firestore();
    return new FirestoreRuntimeStateStore(db, ownsClient, now);
  }
  return new SqliteRuntimeStateStore(resolve(options.sqlitePath ?? DEFAULT_SQLITE_PATH), now);
}
