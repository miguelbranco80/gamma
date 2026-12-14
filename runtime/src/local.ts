import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { NONE, some, type Option, type StepResult, type StateTag } from "./types.ts";

/** The two ends of a compiler-declared, store-local request. */
export interface LocalPort {
  readonly role: "task" | "writer";
  readonly operation: string;
  readonly reply: string;
  readonly signature: string;
}

export type LocalTransfer =
  | { readonly kind: "call"; readonly operation: string; readonly attemptId: number; readonly subject: unknown }
  | { readonly kind: "reply"; readonly operation: string; readonly subject: unknown; readonly value: unknown };

export interface WriterInput<T> {
  readonly batch: string;
  readonly head: T;
  readonly tail: Option<T>;
}

export interface QueuePrefix {
  readonly operation: string;
  readonly head: unknown;
  readonly tail: Option<unknown>;
}

interface Route {
  seq: number;
  caller: string;
  attempt_id: number;
  wait_tag: string;
  subject_json: string;
}

interface Endpoints {
  task: string;
  writer: string;
  start(batch: string, input: WriterInput<unknown>): void;
  check(caller: string, subject: unknown, reply?: { tag: string; value: unknown }): void;
  resume(caller: string, wait: string, reply: string, value: unknown): void;
  verify(subject: unknown, evidence: unknown): boolean;
}

/** Called only inside the store's synchronous SQLite transactions. No I/O
 * with a remote system occurs here. Each batch owns an ordered prefix. */
export class LocalQueue {
  private readonly db: DatabaseSync;
  private readonly port: LocalPort;
  private readonly endpoints: Endpoints;

  constructor(db: DatabaseSync, port: LocalPort, endpoints: Endpoints) {
    this.db = db;
    this.port = port;
    this.endpoints = endpoints;
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_binding (
        slot INTEGER PRIMARY KEY CHECK(slot = 1), definition TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_calls (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        operation TEXT NOT NULL,
        caller TEXT NOT NULL REFERENCES envelopes(id),
        attempt_id INTEGER NOT NULL,
        wait_tag TEXT NOT NULL,
        subject_json TEXT NOT NULL,
        batch TEXT,
        answer_json TEXT,
        UNIQUE(caller, attempt_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_wait_per_caller ON local_calls(caller) WHERE answer_json IS NULL;
      CREATE INDEX IF NOT EXISTS active_local ON local_calls(operation, batch, seq) WHERE answer_json IS NULL;
    `);
    const definition = JSON.stringify([endpoints.task, endpoints.writer, port.operation, port.reply, port.signature]);
    const previous = db.prepare("SELECT definition FROM local_binding WHERE slot = 1").get();
    if (previous && previous.definition !== definition &&
        db.prepare("SELECT 1 FROM local_calls WHERE answer_json IS NULL LIMIT 1").get()) {
      throw new Error("Cannot rebind outstanding local calls to a different interface");
    }
    // An assigned call with no live Writer makes flush() wait forever.
    // Conversely, an orphaned Writer cannot safely advance a caller.
    const broken = db.prepare(`SELECT 1 FROM local_calls AS c
      LEFT JOIN machine_owners AS t ON t.instance_id = c.caller
      LEFT JOIN envelopes AS caller ON caller.id = c.caller
      LEFT JOIN machine_owners AS w ON w.instance_id = c.batch
      LEFT JOIN envelopes AS writer ON writer.id = c.batch
      WHERE c.answer_json IS NULL AND (c.operation != ? OR t.machine_name IS NOT ?
        OR caller.is_terminal IS NOT 0 OR (c.batch IS NOT NULL AND
        (w.machine_name IS NOT ? OR writer.is_terminal IS NOT 0))) LIMIT 1`)
      .get(port.operation, endpoints.task, endpoints.writer);
    const active = db.prepare(`SELECT id, (SELECT COUNT(*) FROM local_calls
        WHERE batch = id AND operation = ? AND answer_json IS NULL) AS waiting
      FROM envelopes JOIN machine_owners ON instance_id = id
      WHERE machine_name = ? AND is_terminal = 0 LIMIT 2`).all(port.operation, endpoints.writer);
    if (broken || active.length > 1 || active.some(r => r.waiting !== 1 && r.waiting !== 2)) {
      throw new Error("Unresolved local calls disagree with the active Writer");
    }
    db.prepare("INSERT OR REPLACE INTO local_binding (slot, definition) VALUES (1, ?)").run(definition);
  }

  flush(): string | null {
    const operation = this.port.operation;
    if (this.db.prepare("SELECT 1 FROM local_calls WHERE operation = ? AND batch IS NOT NULL AND answer_json IS NULL LIMIT 1")
      .get(operation)) return null;
    const rows = this.db.prepare(`SELECT * FROM local_calls WHERE operation = ? AND batch IS NULL
      AND answer_json IS NULL ORDER BY seq LIMIT 2`).all(operation) as unknown as Route[];
    const [first, second] = rows;
    if (!first) return null;
    const batch = JSON.stringify(["writer", operation, first.seq]);
    for (const row of rows) {
      this.endpoints.check(row.caller, JSON.parse(row.subject_json));
      const assigned = this.db.prepare("UPDATE local_calls SET batch = ? WHERE seq = ? AND batch IS NULL")
        .run(batch, row.seq);
      if (assigned.changes !== 1) throw new Error("Lost a queued request while creating the batch");
    }
    this.endpoints.start(batch, {
      batch, head: JSON.parse(first.subject_json),
      tail: second ? some(JSON.parse(second.subject_json)) : NONE,
    });
    return batch;
  }

  // The next outbound command belongs to the remaining callers. In a
  // decision with an atomic reply, skip the entry about to be settled.
  prefix(batch: string, advance = false): QueuePrefix | undefined {
    const rows = this.db.prepare(`SELECT * FROM local_calls WHERE operation = ? AND batch = ?
      AND answer_json IS NULL ORDER BY seq LIMIT 3`).all(this.port.operation, batch) as unknown as Route[];
    if (rows.length > 2) throw new Error("Writer batch exceeded its declared capacity");
    const subjects = rows.map(row => {
      const subject: unknown = JSON.parse(row.subject_json);
      this.endpoints.check(row.caller, subject);
      return subject;
    });
    if (advance) subjects.shift();
    if (!subjects.length) return;
    return { operation: this.port.operation, head: subjects[0], tail: subjects.length === 2 ? some(subjects[1]) : NONE };
  }

  private head(batch: string): Route | undefined {
    return this.db.prepare(`SELECT * FROM local_calls WHERE operation = ? AND batch = ?
      AND answer_json IS NULL ORDER BY seq LIMIT 1`).get(this.port.operation, batch) as unknown as Route | undefined;
  }

  commit(machine: string, id: string, step: StepResult<StateTag>, terminal: boolean): void {
    const transfers = step.transfers ?? [];
    if (transfers.length > 1) throw new Error("Only one local transfer is allowed in a decision");
    const item = transfers[0];
    if (item && item.operation !== this.port.operation) throw new Error("Unbound local operation");
    if (machine === this.endpoints.task) {
      if (step.entered && this.db.prepare("SELECT 1 FROM local_calls WHERE caller = ? AND answer_json IS NULL").get(id)) {
        throw new Error("Cannot leave an unresolved local call");
      }
      if (!item) return;
      if (item.kind !== "call" || !step.entered || terminal) throw new Error("A local call must suspend its caller");
      this.db.prepare(`INSERT INTO local_calls (operation, caller, attempt_id, wait_tag, subject_json)
        VALUES (?, ?, ?, ?, ?)`).run(item.operation, id, item.attemptId, step.nextState.tag, JSON.stringify(item.subject));
      return;
    }
    if (machine !== this.endpoints.writer) throw new Error("Unbound local endpoint");
    const first = this.head(id);
    if (!first) throw new Error("Writer has no pending batch");
    if (item) {
      const original: unknown = JSON.parse(first.subject_json);
      if (item.kind !== "reply" || !isDeepStrictEqual(item.subject, original)) {
        throw new Error("Reply does not belong to the original batch head");
      }
      const tag = this.port.reply.split("::")[1]!;
      this.endpoints.check(first.caller, original, { tag, value: item.value });
      // Check detached values. A hook cannot replace the value after validation.
      if (this.endpoints.verify(original, structuredClone(item.value)) !== true) {
        throw new Error("Unconfirmed local evidence");
      }
      const changed = this.db.prepare(`UPDATE local_calls SET answer_json = ?
        WHERE seq = ? AND batch = ? AND answer_json IS NULL`).run(JSON.stringify(item.value), first.seq, id);
      if (changed.changes !== 1) throw new Error("Local reply already consumed");
      this.endpoints.resume(first.caller, first.wait_tag, this.port.reply, item.value);
    }
    if (terminal !== !this.head(id)) throw new Error("Writer completion disagrees with remaining calls");
  }
}
