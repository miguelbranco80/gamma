import { realpathSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { changed, executing } from "./execution.ts";
import { arithmetic } from "./arithmetic.ts";
import { ProtocolError, sameValue, snapshotValue } from "./protocol.ts";
import { LocalQueue, type WriterInput, type LocalPort, type QueuePrefix } from "./local.ts";
import {
  InstanceAlreadyExistsError,
  InstanceNotFoundError,
  type AttemptId,
  type ClaimGen,
  type DurableAcceptance,
  type EmitCmd,
  type InboundEvent,
  type MachineDefinition,
  type OutboxClaim,
  type ReplyRequest,
  type StateTag,
  type StepResult,
  type WakeStatus,
} from "./types.ts";

// SQLite's INTEGER affinity can still return fractional values. A pending
// request can be unclaimed (generation zero) or waiting to be reclaimed.
function counter(path: string, value: unknown, min: 0 | 1 = 1) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw new ProtocolError(path, min ? "a positive safe integer" : "a nonnegative safe integer");
  }
}

function deliveryCounters(attempt: unknown, generation: unknown, dispatched: boolean) {
  counter("outbox.attempt_id", attempt);
  counter("outbox.claim_gen", generation, dispatched ? 1 : 0);
}

// Keep the next unused ID representable too. SQLite can store an
// integer one past the JS limit that Node then refuses to read back.
function attempts(first: number) {
  counter("envelopes.next_attempt_id", first);
  let next = first;
  return {
    get unused() { return next; },
    allocate() {
      const id = next;
      next = arithmetic("+", id, 1);
      return id;
    },
  };
}

// The same predicates select work and guard the mutation that takes it.
// The caller supplies a fresh observation time on each pass.
const pendingRow = "status = 'Pending'";
const lostLease = "(boot_id != ? OR lease_until_ms <= ?)";
const dueTimerRow = "status = 'Active' AND due_at_ms <= ?";

type Source = MachineDefinition<StateTag, unknown>["source"];

// The next release knows its own ignores. It cannot infer what a
// previous release promised to handle from the saved state tag alone.
// Bind explicit ignores to this exact revision in case an older writer
// later updates an envelope without knowing about this column.
function ignoredAt(id: string, source: Source, tag: string, schema: number, revision: number): string {
  const state = source?.states[tag];
  if (!state?.ignoreTimer && !state?.ignoreReplies?.length) return "[]";
  const names = [...(state.ignoreReplies ?? [])];
  if (state.ignoreTimer && state.timer) names.push(state.timer);
  return JSON.stringify([id, schema, revision, tag, names]);
}

function priorIgnores(id: string, saved: string | null, tag: string, schema: number, revision: number): string[] {
  if (saved === null || saved === "[]") return [];
  const item = JSON.parse(saved);
  return Array.isArray(item) && item.length === 5 && item[0] === id &&
    item[1] === schema && item[2] === revision && item[3] === tag &&
    Array.isArray(item[4]) && item[4].every(x => typeof x === "string") ? item[4] : [];
}

export interface TraceStep {
  readonly instanceId?: string;
  readonly phase: "Init" | "Step" | "Replay";
  readonly eventKind: string;
  readonly stateTag: string;
  readonly deferred: boolean;
  readonly activeOutboxKind: string;
  readonly activeOutboxKinds?: readonly string[];
  readonly slotTarget: string;
  /** The clock read used by this decision, including replay in the same transaction. */
  readonly nowMs?: number;
  readonly pastSafeUntil: boolean;
  readonly stateValue?: unknown;
}

/** The clock sample is genuine but would break the required order. */
export class ClockRegressionError extends Error {
  readonly phase: "decision" | "claim" | "handoff";
  readonly observedMs: number;
  readonly minimumMs: number;

  constructor(phase: ClockRegressionError["phase"], observedMs: number, minimumMs: number) {
    super(`Clock at ${phase} (${observedMs} ms) precedes the required minimum (${minimumMs} ms)`);
    this.name = "ClockRegressionError";
    this.phase = phase;
    this.observedMs = observedMs;
    this.minimumMs = minimumMs;
  }
}

export class RecoveryOwnerError extends Error {
  constructor(message = "Another recovery owner is active for this database") {
    super(message);
    this.name = "RecoveryOwnerError";
  }
}

// The process keeps a write lock in a separate SQLite file. A crash releases
// the OS lock. Main-database transactions remain short and can be inspected.
function ownership(db: string): DatabaseSync | undefined {
  if (db === ":memory:") return;
  const lock = new DatabaseSync(realpathSync(db) + ".owner.sqlite");
  try {
    lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) throw new RecoveryOwnerError();
    throw error;
  }
}

export interface SqliteStoreOptions {
  /** Path to SQLite database file (or ":memory:" for in-memory tests). */
  readonly dbPath: string;
  /** Require a recovery lock on this database, including future opens. */
  readonly exclusiveRecovery?: boolean;
  /** Unique ID for the current worker process boot (changes on restart). */
  readonly bootId: string;
  /** Clock in safe integer milliseconds, injectable for deterministic tests. */
  readonly nowMs?: () => number;
  /** Require ordered decisions and cutoff checks from creation. Sticks to each new instance. */
  readonly enforceClockOrder?: boolean;
  /** Default lease duration in ms for claimed Dispatched outbox rows. */
  readonly leaseDurationMs?: number;
  /** Optional observer receiving every committed SQLite transition for TLA+ trace validation (B_impl <= B_spec). */
  readonly onTrace?: (step: TraceStep) => void;
  readonly onTraceError?: (error: unknown) => void;
  /** Synchronously compare immutable machine parameters to an independent
   * record inside the transaction. Return exactly true to proceed. */
  readonly verifyContext?: (instanceId: string, context: unknown) => boolean;
}

export interface AbandonedClaim {
  readonly instanceId: string;
  readonly attemptId: AttemptId;
  readonly claimGen: ClaimGen;
  readonly kind: string;
  readonly readonly: boolean;
}

export interface DueTimer {
  readonly timerId: number;
  readonly instanceId: string;
  readonly name: string;
  readonly dueAtMs: number;
}

export class SqliteGammaStore {
  readonly db: DatabaseSync;
  readonly #owner?: DatabaseSync;
  readonly #needsOwner: StatementSync;
  readonly bootId: string;
  readonly nowMs: () => number;
  readonly leaseDurationMs: number;
  private readonly onTrace?: (step: TraceStep) => void;
  private readonly onTraceError?: (error: unknown) => void;
  readonly #verifyContext: SqliteStoreOptions["verifyContext"];
  readonly #needsVerifier: StatementSync;
  readonly #requireVerifier: StatementSync;
  readonly #currentClaim: StatementSync;
  readonly #enforceClockOrder: boolean;
  readonly #advanceClock: StatementSync;
  readonly #nextAttempt: StatementSync;
  #queue?: LocalQueue;
  private transactionDepth = 0;
  private workChanged = false;
  private trace: TraceStep[] = [];
  #notifications: Array<() => void> = [];

  // A ticket service installs its ownership requirement and validates the
  // database in one transaction. A rejected startup must leave no marker.
  constructor(opts: SqliteStoreOptions, setup?: (store: SqliteGammaStore) => void) {
    this.bootId = opts.bootId;
    if (opts.exclusiveRecovery !== undefined && typeof opts.exclusiveRecovery !== "boolean") {
      throw new TypeError("Expected a boolean exclusiveRecovery");
    }
    if (opts.enforceClockOrder !== undefined && typeof opts.enforceClockOrder !== "boolean") {
      throw new TypeError("Expected a boolean enforceClockOrder");
    }
    this.#enforceClockOrder = opts.enforceClockOrder ?? false;
    const clock = opts.nowMs ?? (() => Date.now());
    this.nowMs = () => {
      const value = clock.call(this);
      if (!Number.isSafeInteger(value)) throw new ProtocolError("now", "Instant");
      return value === 0 ? 0 : value;
    };
    this.leaseDurationMs = opts.leaseDurationMs ?? 30_000;
    this.onTrace = opts.onTrace;
    this.onTraceError = opts.onTraceError;
    if (opts.verifyContext !== undefined && typeof opts.verifyContext !== "function") {
      throw new TypeError("Expected a context verifier");
    }
    this.#verifyContext = opts.verifyContext;
    this.db = new DatabaseSync(opts.dbPath);
    try {
      if (opts.exclusiveRecovery) this.#owner = ownership(opts.dbPath);
      this.initPragmasAndSchema();
      this.#needsOwner = this.db.prepare("SELECT 1 FROM runtime_requirements WHERE feature = 'exclusiveRecovery'");
      if (!this.#owner && this.#needsOwner.get()) this.#owner = ownership(opts.dbPath);
      this.#needsVerifier = this.db.prepare("SELECT 1 FROM runtime_requirements WHERE feature = 'verifyContext'");
      this.#requireVerifier = this.db.prepare("INSERT OR IGNORE INTO runtime_requirements (feature) VALUES ('verifyContext')");
      this.#advanceClock = this.db.prepare(`UPDATE envelopes SET last_decision_ms = ?
        WHERE id = ? AND last_decision_ms <= ?`);
      this.#nextAttempt = this.db.prepare(`SELECT next_attempt_id, last_decision_ms, EXISTS (
          SELECT 1 FROM outbox WHERE instance_id = envelopes.id AND attempt_id >= next_attempt_id
        ) AS reused FROM envelopes WHERE id = ?`);
      this.#currentClaim = this.db.prepare(`SELECT last_decision_ms FROM outbox JOIN envelopes ON id = instance_id
        WHERE instance_id = ? AND attempt_id = ? AND status = 'Dispatched'
          AND claim_gen = ? AND boot_id = ? AND kind = ?`);
      const activate = () => {
        if (this.#owner && !this.#needsOwner.get()) {
          this.db.exec("INSERT INTO runtime_requirements (feature) VALUES ('exclusiveRecovery')");
        }
        return setup?.(this);
      };
      if (setup) this.withTransaction(activate);
      else activate();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  // A NULL clock has no proven history. Never guess it from a lease, a
  // deadline or the time at which an older database happens to reopen.
  #checkClock(last: unknown, now: number, phase: ClockRegressionError["phase"], claimedAt?: number): boolean {
    if (last === null) return false;
    if (typeof last !== "number" || !Number.isSafeInteger(last))
      throw new ProtocolError("envelopes.last_decision_ms", "Instant");
    if (!Number.isSafeInteger(now)) throw new ProtocolError("now", "Instant");
    const minimum = Math.max(last, claimedAt ?? last);
    if (!Number.isSafeInteger(minimum)) throw new ProtocolError("claim clock", "Instant");
    if (now < minimum) throw new ClockRegressionError(phase, now, minimum);
    return true;
  }

  #checkOwner(): void {
    if (!this.#owner && this.#needsOwner.get()) {
      throw new RecoveryOwnerError("Reopen this connection to acquire the required recovery lock");
    }
  }

  #checkConfiguration(): void {
    this.#checkOwner();
    if (!this.#verifyContext && this.#needsVerifier.get()) {
      throw new Error("This database requires verifyContext");
    }
  }

  #checkContext(id: string, context: unknown): void {
    if (!this.#verifyContext) return;
    if (this.#verifyContext(id, structuredClone(context)) !== true) {
      throw new Error("Unverified instance context");
    }
    // The first decision that relies on the check commits the requirement
    // with the work. SQLite also rolls it back on a failed outer transaction.
    if (this.transactionDepth) this.#requireVerifier.run();
  }

  /** Bind one task and one writer before admitting work or starting recovery. */
  linkWriter<S extends StateTag, A, O extends StateTag, C, W extends StateTag, WO extends StateTag, WC, T, R>(
    task: MachineDefinition<S, A, O, C>,
    writer: MachineDefinition<W, WriterInput<T>, WO, WC>,
    verify: (subject: T, evidence: R) => boolean,
  ): { flush(): string | null } {
    const port = task.local;
    const peer = writer.local;
    if (this.#queue) throw new Error("A Writer is already bound to this store");
    if (typeof verify !== "function") throw new TypeError("A Writer needs a synchronous evidence verifier");
    if (task.name === writer.name || port?.role !== "task" || peer?.role !== "writer" ||
        port.operation !== peer.operation || port.reply !== peer.reply || port.signature !== peer.signature) {
      throw new Error("Task and Writer must implement the same local interface");
    }
    if (this.db.prepare(`SELECT 1 FROM envelopes LEFT JOIN machine_owners ON id = instance_id
        WHERE is_terminal = 0 AND (machine_name IS NULL OR machine_name NOT IN (?, ?)) LIMIT 1`)
      .get(task.name, writer.name)) throw new Error("Unknown active machine in shared store");
    const queue = this.withTransaction(() => new LocalQueue(this.db, port, {
      task: task.name,
      writer: writer.name,
      start: (batch, args) => {
        const acc = this.createInstance(writer, batch, args as WriterInput<T>);
        if (acc.emits.length) throw new Error("A Writer initializer cannot emit notifications");
      },
      check: (id, subject, reply) => {
        if (!task.protocol && !this.#verifyContext) return;
        const context = this.getContext(id);
        task.protocol?.exchange(port.operation, subject, context, reply);
      },
      resume: (id, wait, kind, payload) => {
        const before = this.getState(id);
        if (before?.state.tag !== wait) throw new Error("Local caller is no longer waiting at its saved checkpoint");
        const result = this.#dispatch(task, id, { kind, payload }, true);
        if (!result.accepted || result.deferred || result.emits.length || result.version <= before.version) {
          throw new Error("Local reply did not resume the original task");
        }
      },
      verify: (subject, evidence) => verify(subject as T, evidence as R),
    }));
    this.#queue = queue;
    return { flush: () => this.withTransaction(() => queue.flush()) };
  }

  #prefix(machine: { local?: LocalPort }, id: string, step?: StepResult<StateTag>) {
    if (machine.local?.role !== "writer") return;
    return this.#queue?.prefix(id, step?.transfers?.[0]?.kind === "reply");
  }

  #transfer(machine: { name: string; local?: LocalPort }, id: string, step: StepResult<StateTag>, terminal: boolean): void {
    if (!machine.local && !step.transfers?.length) return;
    if (!this.#queue || !machine.local) throw new Error("Missing local Writer binding");
    this.#queue.commit(machine.name, id, step, terminal);
  }

  private emitTraceInTx(
    phase: "Init" | "Step" | "Replay",
    instanceId: string,
    eventKind: string,
    state: StateTag,
    deferred: boolean,
    now: number,
  ): void {
    if (!this.onTrace) return;
    const activeRows = this.db
      .prepare(
        `SELECT kind FROM outbox
         WHERE instance_id = ? AND status IN ('Pending', 'Dispatched')
         ORDER BY attempt_id DESC`,
      )
      .all(instanceId) as Array<{ kind: string }>;
    const activeOutboxKinds = [...new Set(activeRows.map((r) => r.kind))].sort();
    const val = (state as { value?: { target?: { tag?: string }; safeUntilMs?: number; safeUntil?: number } }).value;
    const slotTarget = val?.target?.tag ?? "NONE";
    const safeCutoff =
      typeof val?.safeUntilMs === "number"
        ? val.safeUntilMs
        : typeof val?.safeUntil === "number"
          ? val.safeUntil
          : null;
    const pastSafeUntil = safeCutoff !== null ? now >= safeCutoff : false;
    this.trace.push({
      instanceId,
      phase,
      eventKind,
      stateTag: state.tag,
      deferred,
      activeOutboxKind: activeRows[0]?.kind ?? "NONE",
      activeOutboxKinds,
      slotTarget,
      pastSafeUntil,
      nowMs: now,
      stateValue: structuredClone(val),
    });
  }

  private initPragmasAndSchema(): void {
    // Pinned durability settings: WAL + synchronous=FULL for real power-loss durability.
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS runtime_requirements (
        feature TEXT PRIMARY KEY NOT NULL
      );

      CREATE TABLE IF NOT EXISTS envelopes (
        id              TEXT PRIMARY KEY,
        schema_ver      INTEGER NOT NULL,
        ver             INTEGER NOT NULL,
        next_attempt_id INTEGER NOT NULL,
        context_json    TEXT NOT NULL DEFAULT '{}',
        state_json      TEXT NOT NULL,
        is_terminal     INTEGER NOT NULL,
        ignored_json    TEXT,
        last_decision_ms INTEGER
      );

      -- Old single-machine databases have no owner row. Keep them readable.
      CREATE TABLE IF NOT EXISTS machine_owners (
        instance_id TEXT PRIMARY KEY REFERENCES envelopes(id) ON DELETE CASCADE,
        machine_name TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS consumed_events (
        instance_id TEXT NOT NULL,
        event_id    TEXT NOT NULL,
        PRIMARY KEY (instance_id, event_id)
      );

      CREATE TABLE IF NOT EXISTS outbox (
        instance_id    TEXT NOT NULL,
        attempt_id     INTEGER NOT NULL,
        claim_gen      INTEGER NOT NULL DEFAULT 0,
        status         TEXT NOT NULL CHECK (status IN ('Pending', 'Dispatched', 'Settled', 'Cancelled')),
        kind           TEXT NOT NULL,
        payload_json   TEXT NOT NULL,
        readonly       INTEGER NOT NULL,
        timeout_ms     INTEGER NOT NULL,
        safe_until_ms  INTEGER,
        boot_id        TEXT,
        lease_until_ms INTEGER,
        PRIMARY KEY (instance_id, attempt_id)
      );

      CREATE INDEX IF NOT EXISTS idx_outbox_status
        ON outbox (instance_id, status);

      CREATE TABLE IF NOT EXISTS timers (
        timer_id    INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        name        TEXT NOT NULL,
        due_at_ms   INTEGER NOT NULL,
        status      TEXT NOT NULL CHECK (status IN ('Active', 'Fired', 'Cancelled'))
      );

      CREATE INDEX IF NOT EXISTS idx_timers_active
        ON timers (instance_id, status, due_at_ms);

      CREATE TABLE IF NOT EXISTS deferred_inbox (
        seq         INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        event_json  TEXT NOT NULL
      );
    `);
    // Legacy envelopes lack evidence of earlier ignores and decision times.
    // Both columns must remain NULL until there is evidence for them.
    const missing = (column: string) => !this.db.prepare("SELECT 1 FROM pragma_table_info('envelopes') WHERE name=?").get(column);
    if (missing("ignored_json") || missing("last_decision_ms")) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        if (missing("ignored_json")) this.db.exec("ALTER TABLE envelopes ADD COLUMN ignored_json TEXT");
        if (missing("last_decision_ms")) this.db.exec("ALTER TABLE envelopes ADD COLUMN last_decision_ms INTEGER");
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  close(): void {
    this.db.close();
    this.#owner?.close();
  }

  /** Runner notifications are best effort. A savepoint can still roll back. */
  emitAfterCommit(emits: readonly EmitCmd[], deliver: (cmd: EmitCmd) => void): void {
    if (!emits.length) return;
    if (!this.transactionDepth) {
      for (const cmd of emits) deliver(cmd);
      return;
    }
    // The host can inspect or modify its acceptance before the outer commit.
    for (const cmd of structuredClone(emits)) this.#notifications.push(() => deliver(cmd));
  }

  /** A nested decision joins the outer commit. Only synchronous work belongs here. */
  withTransaction<T>(fn: () => T): T {
    const outer = this.transactionDepth === 0;
    const point = "gamma_" + this.transactionDepth;
    const start = this.trace.length;
    const notificationStart = this.#notifications.length;
    const dirty = this.workChanged;
    this.db.exec(outer ? "BEGIN IMMEDIATE" : "SAVEPOINT " + point);
    this.transactionDepth++;
    let result: T;
    try {
      // A different connection may have installed the requirement since
      // this worker started. Read it after taking the write lock.
      if (outer) this.#checkConfiguration();
      result = fn();
      if (result && typeof (result as { then?: unknown }).then === "function") {
        throw new TypeError("SQLite transaction callbacks must be synchronous");
      }
      this.db.exec(outer ? "COMMIT" : "RELEASE " + point);
    } catch (err) {
      this.trace.length = start;
      this.#notifications.length = notificationStart;
      this.workChanged = dirty;
      this.db.exec(outer ? "ROLLBACK" : "ROLLBACK TO " + point + "; RELEASE " + point);
      throw err;
    } finally {
      this.transactionDepth--;
    }
    if (outer) {
      // Detach before any callback can reenter the store.
      const committed = this.trace;
      const notifications = this.#notifications;
      this.trace = [];
      this.#notifications = [];
      if (this.workChanged) {
        this.workChanged = false;
        changed(this);
      }
      for (const step of committed) {
        try {
          this.onTrace?.(step);
        } catch (error) {
          // An observer cannot roll back or obscure the durable result.
          try { this.onTraceError?.(error); } catch { /* observation only */ }
        }
      }
      const failures: unknown[] = [];
      for (const notify of notifications) {
        try { notify(); } catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, "SQLite transaction committed. Notification delivery failed.");
    }
    return result;
  }

  /**
   * Shared persistence path used by BOTH create() and dispatch(),
   * ensuring initial timers, outbox intents, and cancellations commit identically.
   */
  protected persistTransitionInTx<S extends StateTag>(
    instanceId: string,
    schemaVer: number,
    expectedVer: number | null,
    nextAttemptId: number,
    res: StepResult<S>,
    isTerminal: boolean,
    now: number,
    contextJson?: string,
    source?: Source,
  ): void {
    this.workChanged = true;
    // 1. Cancel obsolete outbox attempts:
    //    - On `enter` (res.entered === true), auto-cancel prior-state Pending/Dispatched attempts
    //      (matching how `enter` auto-cancels prior-state Active timers) before inserting new intents.
    //    - Also honor any explicit `res.cancelledAttempts` (e.g. during `stay`).
    if (res.entered && expectedVer !== null) {
      this.db
        .prepare(
          `UPDATE outbox SET status = 'Cancelled'
           WHERE instance_id = ? AND status IN ('Pending', 'Dispatched')`,
        )
        .run(instanceId);
    }
    if (res.cancelledAttempts.length > 0) {
      const cancelStmt = this.db.prepare(
        `UPDATE outbox SET status = 'Cancelled'
         WHERE instance_id = ? AND attempt_id = ? AND status IN ('Pending', 'Dispatched')`,
      );
      for (const aid of res.cancelledAttempts) {
        cancelStmt.run(instanceId, aid);
      }
    }

    // 2. Append new Pending outbox intents (claim_gen = 0)
    if (res.outboxCmds.length > 0) {
      const insertOutbox = this.db.prepare(
        `INSERT INTO outbox
           (instance_id, attempt_id, claim_gen, status, kind, payload_json, readonly, timeout_ms, safe_until_ms)
         VALUES (?, ?, 0, 'Pending', ?, ?, ?, ?, ?)`,
      );
      for (const cmd of res.outboxCmds) {
        counter("outbox.attempt_id", cmd.attemptId);
        if (cmd.attemptId >= nextAttemptId)
          throw new ProtocolError("outbox.attempt_id", "an allocated id below the next attempt");
        insertOutbox.run(
          instanceId,
          cmd.attemptId,
          cmd.kind,
          JSON.stringify(cmd.payload ?? null),
          cmd.readonly ? 1 : 0,
          cmd.timeoutMs,
          cmd.safeUntilMs ?? null,
        );
      }
    }

    // 3. Timers: on `enter` (res.entered === true), cancel prior Active timers and arm new ones;
    //    on `stay` (res.entered === false), preserve existing Active timers intact.
    if (res.entered) {
      this.db
        .prepare(`UPDATE timers SET status = 'Cancelled' WHERE instance_id = ? AND status = 'Active'`)
        .run(instanceId);
    }
    if (res.timers.length > 0) {
      const insertTimer = this.db.prepare(
        `INSERT INTO timers (instance_id, name, due_at_ms, status) VALUES (?, ?, ?, 'Active')`,
      );
      for (const t of res.timers) {
        const dueAt = arithmetic("+", t.absolute ? 0 : now, t.delayMs);
        insertTimer.run(instanceId, t.name, dueAt);
      }
    }

    // 4. Insert or update envelope row
    const stateJson = JSON.stringify(res.nextState);
    const ignored = ignoredAt(instanceId, source, res.nextState.tag, schemaVer, arithmetic("+", expectedVer ?? 0, 1));
    if (expectedVer === null) {
      this.db
        .prepare(
          `INSERT INTO envelopes (id, schema_ver, ver, next_attempt_id, context_json, state_json, is_terminal, ignored_json, last_decision_ms)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(instanceId, schemaVer, nextAttemptId, contextJson ?? "{}", stateJson, isTerminal ? 1 : 0, ignored,
          this.#enforceClockOrder ? now : null);
    } else {
      const info = this.db
        .prepare(
          `UPDATE envelopes
           SET schema_ver = ?, ver = ver + 1, next_attempt_id = ?, state_json = ?, is_terminal = ?, ignored_json = ?
           WHERE id = ? AND ver = ?`,
        )
        .run(schemaVer, nextAttemptId, stateJson, isTerminal ? 1 : 0, ignored, instanceId, expectedVer);
      if (Number(info.changes) !== 1) {
        throw new Error(`Optimistic concurrency conflict on envelope ${instanceId} (expected ver=${expectedVer})`);
      }
    }
  }

  protected retireAttemptInTx(instanceId: string, attemptId: AttemptId, claimGen: ClaimGen, kind: string): boolean {
    const info = this.db
      .prepare(
        `UPDATE outbox SET status = 'Settled'
         WHERE instance_id = ? AND attempt_id = ? AND claim_gen = ? AND status = 'Dispatched' AND kind = ?`,
      )
      .run(instanceId, attemptId, claimGen, kind);
    return Number(info.changes) === 1;
  }

  protected retireTimerInTx(instanceId: string, timerId: number, name: string, now: number): boolean {
    const info = this.db
      .prepare(
        `UPDATE timers SET status = 'Fired'
         WHERE timer_id = ? AND instance_id = ? AND name = ? AND ${dueTimerRow}`,
      )
      .run(timerId, instanceId, name, now);
    return Number(info.changes) === 1;
  }

  // A deferred firing has already consumed its timer. Keep the exact
  // generation so a later timer with the same name cannot stand in for it.
  #fired(instanceId: string, kind: string, timerId: number): InboundEvent | undefined {
    if (!Number.isSafeInteger(timerId)) return;
    const timer = this.db.prepare(`SELECT due_at_ms FROM timers
      WHERE instance_id = ? AND name = ? AND timer_id = ? AND status = 'Fired'`)
      .get(instanceId, kind, timerId);
    return timer ? { kind, timerId, payload: { at: timer.due_at_ms } } : undefined;
  }

  #validDeferred(
    machine: Pick<MachineDefinition<StateTag, unknown>, "inputs" | "protocol">,
    id: string, event: InboundEvent, checked: Set<number>,
  ): boolean {
    const { kind, timerId } = event;
    if (event.attemptId !== undefined || event.claimGen !== undefined || kind.includes("::")) return false;
    const inputs = machine.inputs;
    if (timerId === undefined) {
      // Older queued firings omitted identity. Never guess a timer from
      // a name or shape, or admit it through the ordinary caller path.
      if (inputs && (!inputs.events.has(kind) || inputs.timers.has(kind))) return false;
      machine.protocol?.event(event);
      return true;
    }
    if (!inputs?.timers.has(kind) || inputs.events.has(kind) || checked.has(timerId)) return false;
    checked.add(timerId);
    const fired = this.#fired(id, kind, timerId);
    return !!fired && sameValue(event, fired);
  }

  protected enqueueDeferredInTx(instanceId: string, event: InboundEvent): void {
    // Drop already-deduplicated caller IDs. The saved firing time is
    // authoritative even if a low-level driver omitted the timer payload.
    const stored = event.timerId === undefined ? { kind: event.kind, payload: event.payload }
      : this.#fired(instanceId, event.kind, event.timerId);
    if (!stored) throw new Error("Cannot queue a timer without a matching firing");
    this.db
      .prepare(`INSERT INTO deferred_inbox (instance_id, event_json) VALUES (?, ?)`)
      .run(instanceId, JSON.stringify(stored));
  }

  protected takeDeferredInTx(instanceId: string): InboundEvent[] {
    const rows = this.db
      .prepare(`SELECT seq, event_json FROM deferred_inbox WHERE instance_id = ? ORDER BY seq ASC`)
      .all(instanceId) as Array<{ seq: number; event_json: string }>;
    if (rows.length === 0) return [];
    this.db.prepare(`DELETE FROM deferred_inbox WHERE instance_id = ?`).run(instanceId);
    return rows.map((r) => JSON.parse(r.event_json) as InboundEvent);
  }

  protected shouldReplayDeferred(res: StepResult<StateTag>, _prevTag: string): boolean {
    // Explicit `entered` flag from `enter` vs `stay` (replays even on same-state `enter`).
    return res.entered;
  }

  /** Read the immutable parameters of an existing instance and check them if configured. */
  getContext(id: string): unknown {
    const row = this.db.prepare("SELECT context_json FROM envelopes WHERE id = ?").get(id);
    if (!row) throw new InstanceNotFoundError(id);
    if (!this.transactionDepth) this.#checkConfiguration();
    const context: unknown = JSON.parse(String(row.context_json));
    this.#checkContext(id, context);
    return context;
  }

  /** Atomically create a new machine instance (persisting immutable context, initial state, timers, and outbox). */
  createInstance<S extends StateTag, InitArgs, OldS extends StateTag, Ctx = unknown>(
    machine: MachineDefinition<S, InitArgs, OldS, Ctx>,
    instanceId: string,
    args: InitArgs,
  ): DurableAcceptance<S> {
    const now = this.nowMs();
    return this.withTransaction(() => {
      const existing = this.db.prepare(`SELECT 1 FROM envelopes WHERE id = ?`).get(instanceId);
      if (existing) {
        throw new InstanceAlreadyExistsError(instanceId);
      }
      const ids = attempts(1);
      const alloc = ids.allocate;
      if (machine.protocol) {
        args = snapshotValue(args);
        machine.protocol.arguments(args);
      }
      const ctx = (machine.extractContext ? machine.extractContext(args) : {}) as Ctx;
      machine.protocol?.context(ctx);
      this.#checkContext(instanceId, ctx);
      const res = machine.init(args, alloc, now, ctx);
      machine.protocol?.decision(machine.version, res, ctx, this.#prefix(machine, instanceId, res));
      const isTerminal = machine.terminalTags.has(res.nextState.tag);
      this.persistTransitionInTx(instanceId, machine.version, null, ids.unused, res, isTerminal, now, JSON.stringify(ctx), machine.source);
      this.db.prepare("INSERT INTO machine_owners (instance_id, machine_name) VALUES (?, ?)").run(instanceId, machine.name);
      this.#transfer(machine, instanceId, res, isTerminal);
      this.emitTraceInTx("Init", instanceId, "Init", res.nextState, false, now);
      return {
        accepted: true,
        duplicate: false,
        deferred: false,
        version: 1,
        state: res.nextState,
        emits: res.emits,
      };
    });
  }

  /** Migrate owned rows (including already completed tickets) before serving
   * any reads. One incompatible instance aborts the whole deployment. */
  upgrade<S extends StateTag, A, O extends StateTag, C>(machine: MachineDefinition<S, A, O, C>): void {
    this.withTransaction(() => {
      const rows = this.db.prepare(`SELECT id, schema_ver, ver, state_json, context_json, is_terminal, ignored_json FROM envelopes
        JOIN machine_owners ON instance_id = id
        WHERE machine_name = ? AND (schema_ver != ? OR ?) ORDER BY id`)
        .all(machine.name, machine.version, machine.protocol || this.#verifyContext ? 1 : 0);
      for (const row of rows) {
        const state = this.#upgradeRow(machine, String(row.id), Number(row.schema_ver),
          JSON.parse(String(row.state_json)), JSON.parse(String(row.context_json)), row.is_terminal === 1,
          Number(row.ver), row.ignored_json === null ? null : String(row.ignored_json));
        if (row.schema_ver === machine.version && row.is_terminal !== Number(machine.terminalTags.has(state.tag))) {
          throw new Error("Saved terminal flag disagrees with state " + machine.name + "." + state.tag);
        }
      }
    });
  }

  // A valid-looking id can already have been spent. Check against
  // the indexed outbox, including cancelled and settled attempts,
  // before handing work to the adapter. Gaps in the sequence are OK.
  #checkEnvelope(id: string, cutoffClaimAt?: number): void {
    const row = this.#nextAttempt.get(id);
    if (!row) throw new InstanceNotFoundError(id);
    counter("envelopes.next_attempt_id", row.next_attempt_id);
    if (this.#enforceClockOrder && row.last_decision_ms === null)
      throw new Error("Instance created without enforceClockOrder");
    if (cutoffClaimAt !== undefined) this.#checkClock(row.last_decision_ms, cutoffClaimAt, "claim");
    if (row.reused) throw new ProtocolError("envelopes.next_attempt_id", "greater than every saved attempt");
  }

  #upgradeRow<S extends StateTag, A, O extends StateTag, C>(
    machine: MachineDefinition<S, A, O, C>, id: string, version: number, saved: O, ctx: C, wasTerminal: boolean,
    revision: number, ignored: string | null,
  ): S {
    if (version > machine.version) throw new Error("Refusing to dispatch newer state through an older machine");
    machine.protocol?.context(ctx);
    this.#checkContext(id, ctx);
    machine.protocol?.state(version, saved);
    let state: S;
    if (version === machine.version) state = saved as unknown as S;
    else {
      if (!machine.migrate) throw new Error("No migrate() defined on " + machine.name + " for v" + version);
      state = machine.migrate(version, saved, ctx);
      machine.protocol?.state(machine.version, state);
    }
    const terminal = machine.terminalTags.has(state.tag);
    const inputs = machine.inputs;
    const target = machine.source?.states[state.tag];
    const prior = priorIgnores(id, ignored, saved.tag, version, revision);
    const handles = (kind: string) => !machine.source || (!!target && Object.hasOwn(target.on, kind));
    const unavailable = (kind: string) => {
      throw new Error("Migration would strand " + kind + " in " + machine.name + "." + state.tag);
    };
    for (const row of this.db.prepare(`SELECT kind, payload_json, readonly, timeout_ms, attempt_id, safe_until_ms, claim_gen, status FROM outbox
        WHERE instance_id = ? AND status IN ('Pending', 'Dispatched')`).all(id)) {
      deliveryCounters(row.attempt_id, row.claim_gen, row.status === "Dispatched");
      const op = String(row.kind);
      const replies = inputs && [...inputs.replies].filter(reply => reply.startsWith(op + "::"));
      if (terminal || (replies && (!replies.length || !replies.every(reply =>
          handles(reply) || (target?.ignoreReplies?.includes(reply) && prior.includes(reply)))))) unavailable(op);
      machine.protocol?.command({
        kind: op, payload: JSON.parse(String(row.payload_json)), readonly: row.readonly === 1,
        timeoutMs: Number(row.timeout_ms), attemptId: Number(row.attempt_id),
        safeUntilMs: row.safe_until_ms == null ? undefined : Number(row.safe_until_ms),
      }, ctx, this.#prefix(machine, id));
    }
    const active = this.db.prepare("SELECT name FROM timers WHERE instance_id = ? AND status = 'Active'").all(id);
    if (target?.timer && (active.length > 1 || (target.needsActiveTimer && !active.length))) {
      // Migration is not entry. An earlier release may have consumed
      // the clock on a path the new program cannot take.
      unavailable(target.timer);
    }
    for (const row of active) {
      const timer = String(row.name);
      // Preserve the old rule for same-version timers in legacy stores.
      // A new release cannot silently replace a pending handler with ignore.
      const keepsIgnore = target?.ignoreTimer &&
        (prior.includes(timer) || (ignored === null && version === machine.version));
      if (terminal || (inputs && !inputs.timers.has(timer)) ||
          (machine.source && (target?.timer !== timer ||
            (!handles(timer) && !target.defer.includes(timer) && !keepsIgnore)))) unavailable(timer);
    }
    const checked = new Set<number>();
    for (const row of this.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id = ?").all(id)) {
      const event = JSON.parse(String(row.event_json)) as InboundEvent;
      const kind = event.kind;
      // Replay stops at terminal entry. Retain any remaining queued
      // records exactly as saved. Never turn a live queue into history
      // during migration, or allow historical inputs to run again.
      // Migration does not run entry replay. A direct handler would
      // let new callers overtake queued events. Legacy callers without
      // source metadata retain name checks. Timers always need metadata.
      const requireDeferral = machine.source !== undefined || event.timerId !== undefined;
      if (!this.#validDeferred(machine, id, event, checked) || wasTerminal !== terminal ||
          (!terminal && requireDeferral && !target?.defer.includes(kind))) {
        unavailable(kind);
      }
    }
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_calls'").get()) {
      const waiting = this.db.prepare("SELECT wait_tag, operation, subject_json FROM local_calls WHERE caller = ? AND answer_json IS NULL").get(id);
      if (waiting && (terminal || machine.local?.role !== "task" ||
          waiting.wait_tag !== state.tag || !handles(machine.local.reply))) {
        unavailable("local wait " + waiting.wait_tag);
      }
      if (waiting) machine.protocol?.exchange(String(waiting.operation), JSON.parse(String(waiting.subject_json)), ctx);
      if (terminal && this.db.prepare("SELECT 1 FROM local_calls WHERE batch = ? AND answer_json IS NULL").get(id)) {
        unavailable("active batch");
      }
    }
    this.#checkEnvelope(id);
    const next = ignoredAt(id, machine.source, state.tag, machine.version, revision);
    if (version !== machine.version) this.db.prepare("UPDATE envelopes SET schema_ver = ?, state_json = ?, is_terminal = ?, ignored_json = ? WHERE id = ?")
      .run(machine.version, JSON.stringify(state), terminal ? 1 : 0, next, id);
    else if (ignored !== next && (ignored !== null || next === "[]")) this.db.prepare("UPDATE envelopes SET ignored_json = ? WHERE id = ?")
      .run(next, id);
    return state;
  }

  /**
   * Atomically accept one event:
   * - upgrades v1 -> v2 envelope in-place (preserving active timers, outbox, deferred_inbox)
   * - deduplicates eventId / retires (attemptId, claimGen) / retires timerId
   * - runs step(), persists state + timers + outbox, or buffers deferred event
   * - replays deferred_inbox FIFO on every `enter` (`entered === true`) until fixed point
   */
  dispatchEvent<S extends StateTag, InitArgs, OldS extends StateTag, Ctx = unknown>(
    machine: MachineDefinition<S, InitArgs, OldS, Ctx>,
    instanceId: string,
    event: InboundEvent,
  ): DurableAcceptance<S> {
    return this.#dispatch(machine, instanceId, event, false);
  }

  #dispatch<S extends StateTag, InitArgs, OldS extends StateTag, Ctx = unknown>(
    machine: MachineDefinition<S, InitArgs, OldS, Ctx>,
    instanceId: string,
    event: InboundEvent,
    local: boolean,
  ): DurableAcceptance<S> {
    const now = this.nowMs();
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT schema_ver, ver, next_attempt_id, context_json, state_json, is_terminal, ignored_json, last_decision_ms
           FROM envelopes WHERE id = ?`,
        )
        .get(instanceId) as
        | { schema_ver: number; ver: number; next_attempt_id: number; context_json: string; state_json: string; is_terminal: number; ignored_json: string | null; last_decision_ms: number | null }
        | undefined;

      if (!row) {
        throw new InstanceNotFoundError(instanceId);
      }

      this.assertOwner(instanceId, machine.name);
      const ctx = JSON.parse(row.context_json) as Ctx;
      let curState = JSON.parse(row.state_json) as S;
      let curVer = row.ver;
      const ids = attempts(row.next_attempt_id);
      let isTerminal = row.is_terminal === 1;

      const ignores = ignoredAt(instanceId, machine.source, curState.tag, machine.version, curVer);
      if (row.schema_ver === machine.version && (row.ignored_json ?? "[]") === ignores) {
        this.#checkEnvelope(instanceId);
        machine.protocol?.context(ctx);
        this.#checkContext(instanceId, ctx);
        machine.protocol?.state(machine.version, curState);
      } else {
        curState = this.#upgradeRow(machine, instanceId, row.schema_ver, curState as unknown as OldS, ctx, isTerminal, curVer, row.ignored_json);
        isTerminal = machine.terminalTags.has(curState.tag);
      }

      if (machine.protocol) event = snapshotValue(event);
      // Validate the delivery channel *before* touching either claim. Otherwise
      // a single malformed event could settle an attempt and fail to fire a timer.
      const reply = event.kind.includes("::");
      if (local) {
        if (machine.local?.role !== "task" || event.kind !== machine.local.reply) throw new Error("Wrong local reply");
      } else if (event.kind === machine.local?.reply) {
        throw new Error("Only the bound Writer may deliver a local reply");
      } else if (reply) {
        if (event.attemptId === undefined || event.claimGen === undefined || event.timerId !== undefined ||
            (machine.inputs && !machine.inputs.replies.has(event.kind))) {
          throw new Error("Invalid reply delivery for " + event.kind);
        }
      } else if (event.attemptId !== undefined || event.claimGen !== undefined) {
        throw new Error("Only a reply can carry outbox identifiers");
      } else if (machine.inputs) {
        const domain = event.timerId === undefined ? machine.inputs.events : machine.inputs.timers;
        if (!domain.has(event.kind) || (event.timerId === undefined && machine.inputs.timers.has(event.kind))) {
          throw new Error("Invalid input channel for " + event.kind);
        }
      }

      // 1. Deduplicate external eventId
      if (event.eventId !== undefined) {
        const seen = this.db
          .prepare(`SELECT 1 FROM consumed_events WHERE instance_id = ? AND event_id = ?`)
          .get(instanceId, event.eventId);
        if (seen) {
          return {
            accepted: false,
            duplicate: true,
            deferred: false,
            version: curVer,
            state: curState,
            emits: [],
          };
        }
      }

      // 2. Retire (attemptId, claimGen) atomically — rejects duplicates & stale reclaimed workers
      if (event.attemptId !== undefined) {
        if (event.claimGen === undefined) {
          throw new Error(`Reply event for attempt ${event.attemptId} is missing claimGen`);
        }
        const operation = event.kind.slice(0, event.kind.indexOf("::"));
        const retired = this.retireAttemptInTx(instanceId, event.attemptId, event.claimGen, operation);
        if (!retired) {
          return {
            accepted: false,
            duplicate: true,
            deferred: false,
            version: curVer,
            state: curState,
            emits: [],
          };
        }
        // Check the matched row even for a direct reply to a reopened
        // store. A stale, unmatched delivery remains an ordinary duplicate.
        deliveryCounters(event.attemptId, event.claimGen, true);
      }

      // 3. Retire persisted timer atomically — guarantees exact-once firing
      if (event.timerId !== undefined) {
        const fired = this.retireTimerInTx(instanceId, event.timerId, event.kind, now);
        if (!fired) {
          return {
            accepted: false,
            duplicate: true,
            deferred: false,
            version: curVer,
            state: curState,
            emits: [],
          };
        }
      }

      // 4. Terminal states ignore all further events (after marking eventId consumed)
      if (isTerminal) {
        if (event.eventId !== undefined) {
          this.db
            .prepare(`INSERT INTO consumed_events (instance_id, event_id) VALUES (?, ?)`)
            .run(instanceId, event.eventId);
        }
        return {
          accepted: true,
          duplicate: false,
          deferred: false,
          version: curVer,
          state: curState,
          emits: [],
        };
      }

      const alloc = ids.allocate;
      const prevTag = curState.tag;
      machine.protocol?.event(event);
      const keyed = machine.keyedReplies?.has(event.kind);
      let request: ReplyRequest | undefined;
      if (event.attemptId !== undefined && (machine.protocol?.guarded || keyed)) {
        const [kind, tag] = event.kind.split("::");
        const row = this.db.prepare(
          `SELECT kind, attempt_id, claim_gen, status, payload_json FROM outbox WHERE instance_id = ? AND attempt_id = ?`,
        ).get(instanceId, event.attemptId);
        if (!row) throw new Error("Missing outbox request for " + event.kind);
        const payload = JSON.parse(String(row.payload_json));
        machine.protocol?.exchange(kind!, payload, ctx, { tag: tag!, value: event.payload }, this.#prefix(machine, instanceId));
        if (keyed) {
          // Only the row retired above can authorize a close, never a request
          // attached by the caller or cached by a previous worker.
          if (row.status !== "Settled" || row.kind !== kind || row.attempt_id !== event.attemptId || row.claim_gen !== event.claimGen) {
            throw new Error("Missing retired outbox request for " + event.kind);
          }
          request = { kind: kind!, attemptId: event.attemptId, claimGen: event.claimGen!, payload };
        }
      }
      // Check only a real decision. A duplicate or early timer above must
      // not advance the clock. Deferrals count too, even without a revision.
      if (this.#checkClock(row.last_decision_ms, now, "decision") &&
          !this.#advanceClock.run(now, instanceId, now).changes) {
        throw new Error("Decision clock changed during delivery");
      }
      const res = request
        ? machine.step(curState, event, alloc, now, ctx, request)
        : machine.step(curState, event, alloc, now, ctx);
      machine.protocol?.decision(machine.version, res, ctx, this.#prefix(machine, instanceId, res));

      if (event.eventId !== undefined) {
        this.db
          .prepare(`INSERT INTO consumed_events (instance_id, event_id) VALUES (?, ?)`)
          .run(instanceId, event.eventId);
      }

      if (res.deferred) {
        this.enqueueDeferredInTx(instanceId, event);
        this.emitTraceInTx("Step", instanceId, event.kind, curState, true, now);
        return {
          accepted: true,
          duplicate: false,
          deferred: true,
          version: curVer,
          state: curState,
          emits: [],
        };
      }

      const emits: EmitCmd[] = [...res.emits];
      isTerminal = machine.terminalTags.has(res.nextState.tag);
      this.persistTransitionInTx(instanceId, machine.version, curVer, ids.unused, res, isTerminal, now, undefined, machine.source);
      if (local && !res.entered) throw new Error("Local reply was ignored");
      this.#transfer(machine, instanceId, res, isTerminal);
      curState = res.nextState;
      curVer += 1;
      this.emitTraceInTx("Step", instanceId, event.kind, curState, false, now);

      // 5. Replay deferred_inbox FIFO whenever `enter` ran (`entered === true`), until fixed point
      let shouldReplay = this.shouldReplayDeferred(res, prevTag);
      while (shouldReplay && !isTerminal) {
        shouldReplay = false;
        const pending = this.takeDeferredInTx(instanceId);
        const checked = new Set<number>();
        for (const queued of pending) {
          if (!this.#validDeferred(machine, instanceId, queued, checked)) {
            throw new Error("Invalid deferred input " + queued.kind);
          }
        }
        const stillDeferred: InboundEvent[] = [];
        for (let i = 0; i < pending.length; i++) {
          const dEv = pending[i]!;
          const dPrevTag = curState.tag;
          const dRes = machine.step(curState, dEv, alloc, now, ctx);
          machine.protocol?.decision(machine.version, dRes, ctx, this.#prefix(machine, instanceId, dRes));
          if (dRes.deferred) {
            stillDeferred.push(dEv);
          } else {
            isTerminal = machine.terminalTags.has(dRes.nextState.tag);
            this.persistTransitionInTx(instanceId, machine.version, curVer, ids.unused, dRes, isTerminal, now, undefined, machine.source);
            this.#transfer(machine, instanceId, dRes, isTerminal);
            curState = dRes.nextState;
            curVer += 1;
            emits.push(...dRes.emits);
            this.emitTraceInTx("Replay", instanceId, dEv.kind, curState, false, now);
            if (this.shouldReplayDeferred(dRes, dPrevTag)) {
              shouldReplay = true;
              stillDeferred.push(...pending.slice(i + 1));
              break;
            }
          }
        }
        for (const ev of stillDeferred) {
          this.enqueueDeferredInTx(instanceId, ev);
        }
      }

      return {
        accepted: true,
        duplicate: false,
        deferred: false,
        version: curVer,
        state: curState,
        emits,
      };
    });
  }

  /** Refuse a different machine before it can claim work or run a migration. */
  assertOwner(instanceId: string, machine: string): void {
    const row = this.db.prepare("SELECT machine_name FROM machine_owners WHERE instance_id = ?").get(instanceId);
    if (row && row.machine_name !== machine) throw new Error("Instance belongs to a different machine");
  }

  /** Unowned rows predate multi-machine stores. Claim them only in a single-machine deployment. */
  listActiveInstanceIds(machine?: string): string[] {
    const rows = this.db
      .prepare(`SELECT id FROM envelopes LEFT JOIN machine_owners ON instance_id = id
        WHERE is_terminal = 0 AND (? IS NULL OR machine_name IS NULL OR machine_name = ?) ORDER BY id ASC`)
      .all(machine ?? null, machine ?? null) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /** Read current persisted state (useful for tests & queries). */
  getState<S extends StateTag>(instanceId: string): { version: number; schemaVer: number; state: S } | null {
    const row = this.db
      .prepare(`SELECT schema_ver, ver, state_json FROM envelopes WHERE id = ?`)
      .get(instanceId) as { schema_ver: number; ver: number; state_json: string } | undefined;
    if (!row) return null;
    return {
      version: row.ver,
      schemaVer: row.schema_ver,
      state: JSON.parse(row.state_json) as S,
    };
  }

  // A lease is a recovery trigger only when no local call still owns the
  // exact generation. An older boot is immediately recoverable on restart.
  private recovery(instanceId: string, now: number) {
    const rows = this.db.prepare(
      `SELECT attempt_id, claim_gen, kind, readonly, boot_id, lease_until_ms, ${lostLease} AS lost
       FROM outbox WHERE instance_id = ? AND status = 'Dispatched' ORDER BY attempt_id`,
    ).all(this.bootId, now, instanceId) as Array<{
      attempt_id: number; claim_gen: number; kind: string; readonly: number;
      boot_id: string; lease_until_ms: number; lost: number;
    }>;
    if (rows.length) this.#checkEnvelope(instanceId);
    const abandoned: AbandonedClaim[] = [];
    let due: number | undefined;
    for (const row of rows) {
      deliveryCounters(row.attempt_id, row.claim_gen, true);
      if (row.boot_id === this.bootId && executing(this, instanceId, row.attempt_id, row.claim_gen)) continue;
      if (row.lost) {
        abandoned.push({ instanceId, attemptId: row.attempt_id, claimGen: row.claim_gen,
          kind: row.kind, readonly: row.readonly === 1 });
      } else if (due === undefined || row.lease_until_ms < due) {
        due = row.lease_until_ms;
      }
    }
    return { abandoned, due };
  }

  findAbandonedDispatched(instanceId: string, now: number): AbandonedClaim[] {
    return this.recovery(instanceId, now).abandoned;
  }

  /**
   * Conditional CAS reset for abandoned readonly claims:
   * requires BOTH exact `expectedClaimGen` AND still abandoned (dead bootId or expired lease),
   * preventing two concurrent recovery sweeps from resetting a live replacement claim.
   */
  resetAbandonedReadonlyToPending(
    instanceId: string,
    attemptId: AttemptId,
    expectedClaimGen: ClaimGen,
    now: number,
  ): boolean {
    if (executing(this, instanceId, attemptId, expectedClaimGen)) return false;
    return this.withTransaction(() => {
      const info = this.db
        .prepare(
          `UPDATE outbox
           SET status = 'Pending', boot_id = NULL, lease_until_ms = NULL
           WHERE instance_id = ?
             AND attempt_id = ?
             AND claim_gen = ?
             AND status = 'Dispatched'
             AND readonly = 1
             AND ${lostLease}`,
        )
        .run(instanceId, attemptId, expectedClaimGen, this.bootId, now);
      if (Number(info.changes) !== 1) return false;
      if (this.#verifyContext) this.getContext(instanceId);
      this.workChanged = true;
      return true;
    });
  }

  /** Atomically claim Pending outbox rows: Pending -> Dispatched(bootId, claim_gen + 1, leaseUntil). */
  claimPendingOutbox(instanceId: string, now: number, validate?: (claim: OutboxClaim, context: unknown, queue?: QueuePrefix) => void): OutboxClaim[] {
    return this.withTransaction(() => {
      const pending = this.db
        .prepare(
          `SELECT attempt_id, claim_gen, kind, payload_json, readonly, timeout_ms, safe_until_ms
           FROM outbox
           WHERE instance_id = ? AND ${pendingRow}
           ORDER BY attempt_id ASC`,
        )
        .all(instanceId) as Array<{
        attempt_id: number;
        claim_gen: number;
        kind: string;
        payload_json: string;
        readonly: number;
        timeout_ms: number;
        safe_until_ms: number | null;
      }>;

      const claims: OutboxClaim[] = [];
      if (!pending.length) return claims;
      // A clock already behind at claim time must leave these rows Pending.
      this.#checkEnvelope(instanceId, pending.some(row => row.safe_until_ms !== null) ? now : undefined);
      const leaseUntil = arithmetic("+", now, this.leaseDurationMs);
      const updateStmt = this.db.prepare(
        `UPDATE outbox
         SET status = 'Dispatched', claim_gen = ?, boot_id = ?, lease_until_ms = ?
         WHERE instance_id = ? AND attempt_id = ? AND ${pendingRow}`,
      );

      for (const row of pending) {
        deliveryCounters(row.attempt_id, row.claim_gen, false);
        const nextGen = arithmetic("+", row.claim_gen, 1);
        const info = updateStmt.run(nextGen, this.bootId, leaseUntil, instanceId, row.attempt_id);
        if (Number(info.changes) === 1) {
          claims.push({
            instanceId,
            attemptId: row.attempt_id,
            claimGen: nextGen,
            kind: row.kind,
            payload: JSON.parse(row.payload_json),
            readonly: row.readonly === 1,
            timeoutMs: row.timeout_ms,
            safeUntilMs: row.safe_until_ms,
          });
        }
      }
      if (claims.length) this.workChanged = true;
      // Roll back the whole group if either the order or any command fails.
      if (validate || this.#verifyContext) {
        const ctx = this.getContext(instanceId);
        const queue = this.#queue?.prefix(instanceId);
        if (validate) for (const claim of claims) validate(claim, ctx, queue);
      }
      return claims;
    });
  }

  /** A sibling can settle or cancel a claim before its adapter starts.
   * A live reservation still owns its generation past lease expiry. */
  ownsClaim(claim: OutboxClaim): boolean {
    return !!this.#current(claim);
  }

  #current(claim: OutboxClaim) {
    // Another worker could require ownership after the claim committed.
    this.#checkOwner();
    return this.#currentClaim.get(claim.instanceId, claim.attemptId, claim.claimGen, this.bootId, claim.kind);
  }

  /** Sample first. A reentrant callback can cancel a sibling or advance
   * the decision clock after the claim was committed. */
  checkHandoff(claim: OutboxClaim, claimedAt: number, sendNow: number): boolean {
    const row = this.#current(claim);
    if (!row) return false;
    if (claim.safeUntilMs !== null) this.#checkClock(row.last_decision_ms, sendNow, "handoff", claimedAt);
    return true;
  }

  /** Query all Active timers whose deadline is due at `now`. */
  findDueTimers(instanceId: string, now: number): DueTimer[] {
    const rows = this.db
      .prepare(
        `SELECT timer_id, instance_id, name, due_at_ms
         FROM timers
         WHERE instance_id = ? AND ${dueTimerRow}
         ORDER BY due_at_ms ASC, timer_id ASC`,
      )
      .all(instanceId, now) as Array<{
      timer_id: number;
      instance_id: string;
      name: string;
      due_at_ms: number;
    }>;
    return rows.map((r) => ({
      timerId: r.timer_id,
      instanceId: r.instance_id,
      name: r.name,
      dueAtMs: r.due_at_ms,
    }));
  }

  /**
   * Mechanically derive host wakeup liveness from persisted state, outbox, and timers:
   * - RunnableNow: Pending outbox row, abandoned Dispatched row (dead boot / expired lease), or due Active timer.
   * - DueAt(ms):   Earliest future Active timer (or active Dispatched lease expiry).
   * - Blocked:     Terminal or waiting purely for an external signal.
   */
  deriveWake(instanceId: string): WakeStatus {
    const now = this.nowMs();
    const env = this.db
      .prepare(`SELECT is_terminal FROM envelopes WHERE id = ?`)
      .get(instanceId) as { is_terminal: number } | undefined;
    if (!env) return { kind: "Blocked" };

    // Report the first phase of a pump. Each phase selects again because
    // an earlier transition may cancel or replace subsequent work.
    const { abandoned, due: lease } = this.recovery(instanceId, now);
    if (abandoned.length) return { kind: "RunnableNow", reason: "abandoned_dispatched" };

    const timer = this.findDueTimers(instanceId, now)[0];
    if (timer) return { kind: "RunnableNow", reason: `due_timer:${timer.name}` };

    const pending = this.db.prepare(`SELECT 1 FROM outbox WHERE instance_id = ? AND ${pendingRow} LIMIT 1`)
      .get(instanceId);
    if (pending) return { kind: "RunnableNow", reason: "pending_outbox" };

    if (env.is_terminal === 1) return { kind: "Blocked" };

    // No work is ready. Prefer the timer name when two deadlines coincide.
    const nextTimer = this.db
      .prepare(
        `SELECT name, due_at_ms FROM timers
         WHERE instance_id = ? AND status = 'Active'
         ORDER BY due_at_ms ASC, timer_id ASC LIMIT 1`,
      )
      .get(instanceId) as { name: string; due_at_ms: number } | undefined;

    if (nextTimer && (lease === undefined || nextTimer.due_at_ms <= lease)) {
      return { kind: "DueAt", dueAtMs: nextTimer.due_at_ms, timerName: nextTimer.name };
    }
    if (lease !== undefined) return { kind: "DueAt", dueAtMs: lease, timerName: "outbox_lease" };
    return { kind: "Blocked" };
  }
}
