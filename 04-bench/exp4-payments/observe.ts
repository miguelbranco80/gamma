// Observe persisted work using a separate connection, after the outer commit.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { TraceStep } from "@gamma/runtime";
import { Recipients } from "./providers.ts";
import type { WriterStateV1 } from "./generated/writer.ts";

type Trace = Omit<TraceStep, "stateValue">;
const keys = ['["A","same"]', '["B","same"]'];
function id(key: string) {
  const index = keys.indexOf(key);
  assert.notEqual(index, -1, "Unknown payout " + key);
  return index + 1;
}
interface Commit {
  rev: number;
  p: string[];
  waiting: number[];
  batch: number[];
  phase: string;
  cursor: number[];
  event: string;
  who: number;
  effect: string;
}

function read(db: DatabaseSync, t?: Trace): Commit {
  const envelopes = db.prepare("SELECT id, schema_ver, state_json FROM envelopes").all();
  const rows = db.prepare("SELECT caller, batch FROM local_calls WHERE answer_json IS NULL ORDER BY seq").all();
  const waiting = rows.filter(r => r.batch === null).map(r => id(String(r.caller)));
  const batch = rows.filter(r => r.batch !== null).map(r => id(String(r.caller)));
  const p = keys.map(key => {
    const row = envelopes.find(x => x.id === key);
    if (!row) return "New";
    const state = JSON.parse(String(row.state_json));
    return String(state.tag === "Returned" ? state.value.tag : state.tag);
  });
  const revisions = new Set(envelopes.filter(e => keys.includes(String(e.id))).map(e => Number(e.schema_ver)));
  assert.equal(revisions.size, 1);
  const rev = [...revisions][0]!;
  const current = envelopes.find(e => !keys.includes(String(e.id)));
  const writer: WriterStateV1 | undefined = current && JSON.parse(String(current.state_json));
  const active = writer && writer.tag !== "Complete" ? writer : undefined;
  const phase = active?.tag ?? "Idle";
  const cursor = active ? [id(active.value.head.payment.operation)] : [];
  if (active?.value.tail.tag === "Some") cursor.push(id(active.value.tail.value.payment.operation));
  let event = "Upgrade", who = 0, effect = "None";
  if (t) {
    const instance = t.instanceId!;
    const commands = db.prepare("SELECT kind FROM outbox WHERE instance_id = ? AND status IN ('Pending','Dispatched')")
      .all(instance);
    assert.ok(commands.length <= 1);
    if (commands.length) effect = String(commands[0]!.kind);
    if (keys.includes(instance)) {
      who = id(instance);
      event = t.phase === "Init" ? "Submit" : t.eventKind;
      if (waiting.includes(who)) {
        assert.equal(effect, "None");
        effect = "Ledger.record";
      }
    } else {
      assert.equal(instance, current?.id);
      if (t.phase === "Init") event = "Flush";
      else if (t.eventKind === "Storage.write::Submitted") event = "Submitted";
      else if (t.eventKind === "Storage.watch::Confirmed") event = "Confirmed";
      else throw new Error("Unexpected real Writer event " + t.eventKind);
      const head = db.prepare(`SELECT caller FROM local_calls WHERE batch = ? AND answer_json IS NOT NULL
        ORDER BY seq DESC LIMIT 1`).get(instance);
      who = event === "Confirmed" ? id(String(head?.caller)) : batch[0]!;
    }
  }
  return { rev, p, waiting, batch, phase, cursor, event, who, effect };
}

export async function observe(work: string, lost: "A" | "B", reverse: boolean,
  a: typeof import("./generated/payout.ts"), b: typeof import("./generated/payout-v2.ts"),
  w: typeof import("./generated/writer.ts")) {
  const path = join(work, "store.sqlite");
  const db = new DatabaseSync(path);
  const bank = new Recipients(join(work, "recipient.sqlite"));
  const trace: Commit[] = [], failures: unknown[] = [];
  for (const [i, name] of ["Ann", "Bob"].entries()) bank.expect(keys[i]!, name, 10001);
  let nested = 0;
  const opts = {
    db: path, writer: w.writerProgram, externals: bank.externals, verify: bank.verify,
    onTrace(t: Trace) {
      if (t.eventKind === "Ledger.record::Recorded") { nested++; return; }
      if (t.eventKind === "Storage.watch::Confirmed") {
        assert.equal(nested, 1);
        nested = 0;
      }
      trace.push(read(db, t));
    },
    onError(error: unknown) { failures.push(error); },
  };
  try {
    const one = a.openPayout(opts);
    try {
      one.for("A").submit("same", { payee: "Ann", gross: 10001, currency: "CHF" });
      one.for("B").submit("same", { payee: "Bob", gross: 10001, currency: "CHF" });
      await one.step();
      bank.afterPost = order => {
        if (order.operation === JSON.stringify([lost, "same"])) throw new Error("Lost bank response");
      };
      await assert.rejects(one.step(), /Lost bank response/);
    } finally { await one.close(); }

    const two = a.openPayout(opts);
    try {
      await two.step();
      if (reverse) {
        // Inject a storage error between enqueue and flush. Keep the same
        // entries, authoritative receipts, membership and final answers.
        db.exec("UPDATE local_calls SET seq = -seq");
      }
      assert.equal(two.flush(), true);
      await two.step();
      await two.step();
    } finally { await two.close(); }

    const three = b.openPayout(opts);
    try {
      trace.push(read(db));
      await three.step();
      for (const scope of ["A", "B"]) {
        const answer = three.for(scope).resume("same").status("v2");
        assert.equal(answer.status, "Paid");
        assert.deepEqual(answer.entry, { tag: "Some", value: "entry/" + JSON.stringify([scope, "same"]) });
      }
    } finally { await three.close(); }
    assert.deepEqual(failures, []);
    assert.equal(nested, 0);
    assert.deepEqual(trace.map(row => row.event), [
      "Submit", "Submit", "Approvals.check::Granted", "Approvals.check::Granted", "Bank.post::Posted",
      "Bank.post::UncertainCrash", "Bank.lookup::Found", "Flush", "Submitted", "Confirmed", "Upgrade", "Confirmed",
    ]);
    return trace;
  } finally { db.close(); bank.close(); }
}

export function render(trace: Commit[]) {
  const seq = (values: (string | number)[]) => "<<" + values.map(v => JSON.stringify(v)).join(",") + ">>";
  return trace.map(t => "  <<" + [
    t.rev, seq(t.p), seq(t.waiting), seq(t.batch), JSON.stringify(t.phase), seq(t.cursor),
    JSON.stringify(t.event), t.who, JSON.stringify(t.effect),
  ].join(", ") + ">>").join(",\n");
}
