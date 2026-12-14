import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { type Decide, type Event, type Slot, type State, other } from "./decisions.ts";

export type Order = { id: string, payee: string, gross: number, currency: "CHF" };
export type Payment = Order & { owner: Slot, operation: string, net: number };
export type BankReceipt = { operation: string, posting: string };
export type Receipt = BankReceipt & { entry: string };
type Job = Payment & { posting?: string, entry?: string };
type Version = 1 | 2;

export function fee(gross: number) {
  if (!Number.isSafeInteger(gross) || gross < 1) throw new Error("invalid gross");
  return Number(BigInt(gross) / 100n);
}

function intent(owner: Slot, order: Order): Payment {
  const { id, payee, gross, currency } = order;
  if (!id || !payee || currency !== "CHF") throw new Error("invalid order");
  return { id, payee, gross, currency, owner,
    operation: JSON.stringify([owner, id]), net: gross - fee(gross) };
}

// The driver supplies the authenticated owner. One request slot per owner.
// Every mutation runs in an immediate transaction. No network IO inside it.
export class Service {
  db: DatabaseSync;
  decide: Decide;
  version: Version;
  beforeCommit: () => void = () => {};
  constructor(path: string, decide: Decide, version: Version) {
    this.db = new DatabaseSync(path);
    this.decide = decide;
    this.version = version;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS snapshot(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(owner INTEGER PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(seq INTEGER PRIMARY KEY, effect TEXT, owner INTEGER, body TEXT);
    `);
    this.atomic(() => {
      const row = this.db.prepare("SELECT body FROM snapshot WHERE id=1").get();
      if (!row) this.save({ 1: "Empty", 2: "Empty", head: 0 });
      else {
        const old = JSON.parse(String(row.body));
        if (old.v === 2 && version === 1) throw new Error("old writer");
        if (!old.v && version === 2) this.save(old);
      }
    });
  }
  atomic<T>(f: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = f();
      this.beforeCommit();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private save(state: State) {
    const body = this.version === 1 ? state : { v: 2, tasks: [state[1], state[2]], first: state.head };
    this.db.prepare("INSERT OR REPLACE INTO snapshot VALUES(1,?)").run(JSON.stringify(body));
  }
  state(): State {
    const raw = JSON.parse(String(this.db.prepare("SELECT body FROM snapshot WHERE id=1").get()!.body));
    if (raw.v === 2) {
      if (this.version === 1) throw new Error("old writer");
      return { 1: raw.tasks[0], 2: raw.tasks[1], head: raw.first };
    }
    return raw;
  }
  private read(i: Slot): Job | undefined {
    const row = this.db.prepare("SELECT body FROM jobs WHERE owner=?").get(i);
    if (!row) return undefined;
    const job: Job = JSON.parse(String(row.body));
    assert.equal(job.owner, i, "wrong owner");
    return job;
  }
  private put(job: Job) {
    this.db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?)").run(job.owner, JSON.stringify(job));
  }
  private commit(event: Event, i: Slot, evidence?: BankReceipt | Receipt): boolean {
    const d = this.decide(this.state(), event, i);
    if (!d) return false;
    const job = this.read(i)!;
    if (event === "Ack" || event === "Found" || event === "Confirm") {
      if (!evidence || evidence.operation !== job.operation || !evidence.posting) return false;
      if (event === "Confirm") {
        if (evidence.posting !== job.posting || !("entry" in evidence) || !evidence.entry) return false;
        job.entry = evidence.entry;
      } else job.posting = evidence.posting;
      this.put(job);
    }
    const items = d.effect === "WriteBoth" ? [job, this.read(other(i))!] : [job];
    this.db.prepare("INSERT INTO commands(effect,owner,body) VALUES(?,?,?)")
      .run(d.effect, i, JSON.stringify(items));
    this.save(d.state);
    return true;
  }
  submit(i: Slot, order: Order) {
    const request = intent(i, order);
    this.atomic(() => {
      const previous = this.read(i);
      if (previous) {
        const { posting, entry, ...stored } = previous;
        assert.deepEqual(stored, request, "conflicting intent");
        return;
      }
      this.put(request);
      assert(this.commit("Submit", i));
    });
    return this.resume(i, request.id);
  }
  resume(i: Slot, id: string) {
    if (this.read(i)?.id !== id) throw new Error("no such ticket");
    return {
      status: (api: Version) => this.atomic(() => {
        const job = this.read(i)!;
        const phase = this.state()[i];
        if (phase === "Cancelled") return { status: "Cancelled" };
        if (phase === "Paid") {
          assert(job.posting && job.entry);
          if (api === 1) return { status: "Paid", receipt: job.posting };
          return { status: "Paid", receipt: job.posting, entry: job.entry };
        }
        if (api === 2 && job.posting) return { status: "Posted", receipt: job.posting };
        return { status: "Pending" };
      }),
      cancel: () => this.atomic(() => this.commit("Cancel", i)),
    };
  }
  // Trusted worker side. Receipts and authorization are supplied by the test driver.
  worker(i: Slot, event: Exclude<Event, "Submit" | "Cancel">, evidence?: BankReceipt | Receipt) {
    return this.atomic(() => this.commit(event, i, evidence));
  }
  command(i: Slot, effect: "Pay" | "Lookup" | "Watch") {
    const row = this.db.prepare("SELECT body FROM commands WHERE owner=? AND effect=?").get(i, effect);
    assert(row, "missing command " + effect);
    return (JSON.parse(String(row.body)) as Job[])[0];
  }
  close() { this.db.close(); }
}
