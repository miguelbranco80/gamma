import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Decide, type Slot, native, loadTable, other } from "./decisions.ts";
import { Service, fee, type Order } from "./host.ts";
import { Providers } from "./providers.ts";

const [graph, dir, mode = "both", action = "all"] = process.argv.slice(2);
const slots = [1, 2] as const;
const table = loadTable(graph);
const engine = mode === "native" ? native : table.decide;
const order = (i: Slot): Order => ({ id: "same", gross: 10001, payee: i === 1 ? "Ann" : "Bob", currency: "CHF" });

// Expected values are external to the decision graph and the host serializer.
const op = (i: Slot) => i === 1 ? '[1,"same"]' : '[2,"same"]';
const posting = (i: Slot) => "bank/" + op(i);
const entry = (i: Slot) => "entry/" + op(i);
const payment = (i: Slot) => ({ ...order(i), owner: i, operation: op(i), net: 9901 });
const item = (i: Slot) => ({ ...payment(i), posting: posting(i) });
const pending = { status: "Pending" };
function open(path: string, decide: Decide, version: 1 | 2) {
  return new Service(join(path, "service.sqlite"), decide, version);
}
function remote(path: string) { return new Providers(join(path, "providers.sqlite")); }
function bodies(db: DatabaseSync, sql: string) {
  return db.prepare(sql).all().map(row => JSON.parse(String(row.body)));
}
function observe(s: Service, i: Slot, phase: "pending" | "posted" | "paid") {
  const ticket = s.resume(i, "same");
  const paid = { status: "Paid", receipt: posting(i) };
  assert.deepEqual(ticket.status(1), phase === "paid" ? paid : pending, "legacy projection");
  const visible = phase === "paid" ? { ...paid, entry: entry(i) } :
    phase === "posted" ? { status: "Posted", receipt: posting(i) } : pending;
  assert.deepEqual(ticket.status(2), visible, "current projection");
}
function dump(s: Service) {
  return ["snapshot", "jobs", "commands"].map(name =>
    s.db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all());
}
function rollback(s: Service, change: () => unknown) {
  const before = dump(s);
  s.beforeCommit = () => { throw new Error("rollback probe"); };
  assert.throws(change, /rollback probe/);
  s.beforeCommit = () => {};
  assert.deepEqual(dump(s), before);
}
function deliver(s: Service, p: Providers, i: Slot, lost: boolean) {
  const receipt = p.post(s.command(i, "Pay"));
  if (lost) {
    assert(s.worker(i, "Lost"));
    observe(s, i, "pending");
    assert(s.worker(i, "Found", p.lookup(s.command(i, "Lookup").operation)));
  } else assert(s.worker(i, "Ack", receipt));
  observe(s, i, "posted");
}
function two(path: string, decide: Decide, first: Slot, lost: number, prefix: number,
             before: 1 | 2, after: 1 | 2) {
  mkdirSync(path);
  let s = open(path, decide, before);
  let p = remote(path);
  const second = other(first);
  const batch = [first, second];
  for (const i of slots) {
    rollback(s, () => s.submit(i, order(i)));
    s.submit(i, order(i));
    for (const change of [{ gross: 10002 }, { payee: "Elsewhere" }])
      assert.throws(() => s.submit(i, { ...order(i), ...change }), /conflicting intent/);
    assert.throws(() => s.resume(i, "missing"), /no such ticket/);
    rollback(s, () => s.worker(i, "Open"));
    assert(s.worker(i, "Open"));
    assert(!s.resume(i, "same").cancel());
    deliver(s, p, i, (lost & i) !== 0);
  }
  rollback(s, () => s.worker(first, "Flush"));
  assert(s.worker(first, "Flush"));
  const writes = bodies(s.db, "SELECT body FROM commands WHERE effect LIKE 'Write%'");
  assert.deepEqual(writes, [batch.map(item)], "stored batch");
  p.write(writes[0], prefix);
  const answered = prefix > 0;
  if (answered) {
    const proof = p.receipt(op(first));
    rollback(s, () => s.worker(first, "Confirm", proof));
    assert(s.worker(first, "Confirm", proof));
  }
  // Prefix 2 simulates storage committing both but only the first reply arriving.
  const head = answered ? second : first;
  assert(s.worker(head, "Uncertain"));
  s.close();
  p.close();
  s = open(path, decide, after);
  p = remote(path);
  assert.equal(s.state().head, head, "wrong head after restore");
  const recovered = dump(s);
  for (const i of slots) {
    s.submit(i, order(i));
    observe(s, i, i === first && answered ? "paid" : "posted");
    assert(!s.resume(i, "same").cancel());
  }
  assert.deepEqual(dump(s), recovered, "retry changed history");
  assert.equal(s.command(head, "Watch").operation, op(head), "wrong watch");
  p.finish();
  const stale = p.receipt(op(other(head)));
  assert(!s.worker(head, "Confirm", stale), "swapped receipt");
  assert(!s.worker(head, "Confirm", { ...stale, operation: op(head) }), "wrong posting");
  assert(!s.worker(other(head), "Confirm", stale), "out of turn or duplicate");
  assert.deepEqual(dump(s), recovered);
  for (const i of batch.slice(answered ? 1 : 0)) {
    const receipt = p.receipt(op(i));
    assert(s.worker(i, "Confirm", receipt));
    assert(!s.worker(i, "Confirm", receipt));
  }
  for (const i of slots) observe(s, i, "paid");
  assert.deepEqual(bodies(s.db, "SELECT body FROM commands WHERE effect='Pay' ORDER BY seq"),
                   slots.map(i => [payment(i)]), "payment log");
  assert.deepEqual(bodies(p.db, "SELECT body FROM calls ORDER BY seq"), slots.map(payment), "bank calls");
  assert.deepEqual(bodies(p.db, "SELECT body FROM bank ORDER BY rowid"), slots.map(payment), "bank postings");
  assert.deepEqual(bodies(p.db, "SELECT body FROM batches ORDER BY seq"), [batch.map(item)], "storage calls");
  assert.deepEqual(p.db.prepare("SELECT * FROM ledger ORDER BY rowid").all().map(row => ({...row})),
    batch.map(i => ({ op: op(i), posting: posting(i), entry: entry(i) })), "ledger entries");
  assert.deepEqual(bodies(s.db, "SELECT body FROM commands WHERE effect='Answer' ORDER BY seq"),
    batch.map(i => [{ ...item(i), entry: entry(i) }]), "answer routes");
  s.close();
  p.close();
}

function cancellation(path: string, decide: Decide) {
  mkdirSync(path);
  const s = open(path, decide, 1);
  const p = remote(path);
  const a = s.submit(1, order(1));
  assert(a.cancel());
  assert(!s.worker(1, "Open"));
  assert.deepEqual(s.submit(1, order(1)).status(1), { status: "Cancelled" });
  s.submit(2, order(2));
  assert(s.worker(2, "Open"));
  deliver(s, p, 2, false);
  assert(s.worker(2, "Flush"));
  const writes = bodies(s.db, "SELECT body FROM commands WHERE effect='Write'");
  assert.deepEqual(writes, [[item(2)]]);
  p.write(writes[0], 1);
  assert(s.worker(2, "Confirm", p.receipt(op(2))));
  observe(s, 2, "paid");
  assert.deepEqual(bodies(p.db, "SELECT body FROM calls"), [payment(2)]);
  s.close();
  p.close();
}

// Exit without closing either connection. The first exit interrupts a live
// transaction after the bank has committed. The second loses the HTTP worker.
function crash(which: string) {
  const s = open(dir, engine, 1);
  const p = remote(dir);
  if (which === "bank") {
    for (const i of slots) {
      s.submit(i, order(i));
      assert(s.worker(i, "Open"));
    }
    const receipt = p.post(s.command(1, "Pay"));
    s.beforeCommit = () => process.exit(77);
    s.worker(1, "Ack", receipt);
  } else {
    assert.equal(s.state()[1], "Sent");
    assert(s.worker(1, "Lost"));
    deliver(s, p, 2, false);
    assert(s.worker(1, "Found", p.lookup(s.command(1, "Lookup").operation)));
    assert(s.worker(2, "Flush"));
    p.write(bodies(s.db, "SELECT body FROM commands WHERE effect='WriteBoth'")[0], 1);
    assert(s.worker(2, "Confirm", p.receipt(op(2))));
    process.exit(78);
  }
  throw new Error("missed crash");
}
function restart(path: string, name: string, decide: Decide) {
  mkdirSync(path);
  for (const [stage, code] of [["bank", 77], ["ledger", 78]] as const) {
    const child = spawnSync(process.execPath, [process.argv[1], graph, path, name, stage], { encoding: "utf8" });
    assert.equal(child.status, code, child.stderr);
  }
  const s = open(path, decide, 2);
  const p = remote(path);
  assert.deepEqual(s.submit(1, order(1)).status(1), pending);
  observe(s, 1, "posted");
  observe(s, 2, "paid");
  assert(!s.resume(1, "same").cancel());
  assert(!s.worker(1, "Confirm", p.receipt(op(2))));
  assert(s.worker(1, "Uncertain"));
  p.finish();
  assert(s.worker(1, "Confirm", p.receipt(s.command(1, "Watch").operation)));
  for (const i of slots) observe(s, i, "paid");
  assert.deepEqual(bodies(p.db, "SELECT body FROM calls ORDER BY seq"), slots.map(payment));
  assert.deepEqual(bodies(p.db, "SELECT body FROM batches"), [[item(2), item(1)]]);
  s.close();
  p.close();
}

if (action === "bank" || action === "ledger") crash(action);
else if (action === "witness") two(dir, engine, 2, 1, 1, 1, 2);
else {
  console.log("control comparison", table.compare());
  assert.equal(fee(10001), 100);
  assert.equal(fee(Number.MAX_SAFE_INTEGER), 90071992547409);
  for (const n of [0, -1, 1.5, Infinity, NaN, 2 ** 53]) assert.throws(() => fee(n));
  for (const [name, decide] of [["table", table.decide], ["native", native]] as const) {
    let count = 0;
    for (const first of slots) for (const loss of [0, 1, 2, 3]) for (const prefix of [0, 1, 2]) {
      for (const [from, to] of [[1, 1], [1, 2], [2, 2]] as const)
        two(join(dir, name + ++count), decide, first, loss, prefix, from, to);
    }
    cancellation(join(dir, name + "-cancel"), decide);
    restart(join(dir, name + "-restart"), name, decide);
    console.log(name, count, "reopen cases, cancellation and two forced process exits OK");
  }
}
