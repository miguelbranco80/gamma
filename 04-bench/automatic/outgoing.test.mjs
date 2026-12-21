// Compare equations inferred without policies to independently expected
// queued values. The recipient can do something else after the handoff.
import assert from "node:assert/strict";
import { alteredPlan } from "./plan-mutation.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash, same } from "../../compiler/bin/model/load.mjs";
import { induct, inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inductionChanges, printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { shortEqualArguments } from "../../compiler/bin/model/outgoing-text.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { inspectFact } from "../../compiler/bin/model/invariant-samples.mjs";
import { variants } from "../auto-holdout/fresh/warehouse/variants.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = stripped("04-bench/exp4-payments/payout-v2.gamma");
const facts = (r, op) => r.outgoing.rows.filter(row => row.operation === op).flatMap(row => row.facts);
const lost = (p,q) => inductionChanges(p,q).filter(r => r.kind === "outgoing");
const eq = (a,b,extra) => ({ a, op: "==", b, ...extra });
const has = (fs, expected) => assert.ok(fs.some(f => same(f, expected)), JSON.stringify({ expected, fs }));
const store = () => new SqliteGammaStore({ dbPath: ":memory:", bootId: "check", nowMs: () => 0 });

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-requests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  for (const name of ["protocol","writer"]) {
    writeFileSync(join(dir, name + ".gamma"), stripped("04-bench/exp4-payments/" + name + ".gamma"));
  }
  const prove = (source, keep = false) => {
    writeFileSync(file, source);
    const r = sourceFacts(gamma, file, keep ? dir : undefined);
    assert.equal(r.status, "proved", r.error);
    assert.equal(r.outgoing.status, "analyzed", r.outgoing.error);
    return r;
  };
  return { dir, file, prove };
}

test("a task queues the same amount and destination at the bank and hands its posting to the real Writer", async t => {
  const { dir, file, prove } = setup(t);
  const p = prove(payout);
  for (const op of ["Approvals.check","Bank.post","Bank.lookup","Ledger.record"]) {
    const root = op === "Ledger.record" ? "sent.item.payment." : "sent.order.";
    const fs = facts(p, op);
    for (const name of ["operation","payee","currency","gross"]) has(fs, eq(root + name, "start." + name));
    has(fs, eq(root + "fee", "start.gross", { plus: root + "net" }));
    has(fs, eq(root + "fee", "start.gross", { divisor: 100 }));
  }
  has(facts(p, "Bank.post"), eq("sent.permit", "input"));
  assert.deepEqual(shortEqualArguments(p), []);
  const printed = [];
  printInduction(p, line => printed.push(line));
  assert.match(printed.join("\n"), /Bank.post.*sent.order.fee \+ sent.order.net = start.gross/);
  assert.match(printed.join("\n"), /Bank.post.*sent.order.fee = start.gross \/ 100/);

  const id = JSON.stringify(["shop","42"]), payee = "Anna";
  const { bindings: { writerMachine: writer } } = await compile(gamma, join(dir, "writer.gamma"));
  const order = "payment(operation, payee, currency, gross), authorization";
  const run = async (drift = false) => {
    const { bindings: { payoutMachine: m } } = await compile(gamma, file);
    const db = store();
    try {
      const queue = db.linkWriter(m, writer, () => { throw Error("No ledger receipt in this test"); });
      db.createInstance(m, id, { operation: id, payee, currency: "CHF", gross: 347 });
      const next = () => db.claimPendingOutbox(id, 0, m.protocol.command)[0];
      const answer = ({ kind, attemptId, claimGen }, tag, payload) => db.dispatchEvent(m, id, {
        kind: kind + "::" + tag, attemptId, claimGen, payload,
      });
      const check = next();
      assert.equal(check.kind, "Approvals.check");
      answer(check, "Granted", "grant");
      if (drift) db.db.exec("UPDATE outbox SET payload_json=json_set(payload_json, '$.order.net', 345) WHERE kind='Bank.post'");
      const bank = next();
      assert.equal(bank.kind, "Bank.post");
      assert.equal(bank.payload.permit, "grant");
      answer(bank, "Posted", "posting");
      const [item] = db.claimPendingOutbox(queue.flush(), 0, writer.protocol.command);
      assert.deepEqual(item.payload.head, { payment: check.payload.order, posting: "posting" });
      return bank.payload.order;
    } finally { db.close(); }
  };
  const initial = { operation: id, payee, currency: "CHF", gross: 347, fee: 3, net: 344 };
  assert.deepEqual(await run(), initial);
  // The unmodified code still proves conservation. Changing the stored
  // command after that decision preserves the wire type but breaks the sum.
  const changed = await run(true);
  assert.equal(changed.net, 345);
  const sum = facts(p,"Bank.post").find(f => f.plus && f.b === "start.gross");
  assert.ok(inspectFact({ start: { gross: 347 }, sent: { order: changed } }, sum));
  for (const [change, patch, expected] of [
    [payout.replace("gross / 100", "gross / 200"), { fee: 1, net: 346 }, eq("sent.order.fee", "start.gross", { divisor: 100 })],
    [payout.replace("gross - charge", "gross - charge + 1"), { net: 345 }, eq("sent.order.fee", "start.gross", { plus: "sent.order.net" })],
    [payout.replace(order, order.replace("gross", "gross + 1")), { gross: 348, net: 345 }, eq("sent.order.gross", "start.gross")],
    [payout.replace(order, order.replace("operation, payee", "payee, operation")), { operation: payee, payee: id }, eq("sent.order.operation", "start.operation")],
  ]) {
    const q = prove(change);
    has(lost(p,q).filter(r => r.subject === "Bank.post").map(r => r.fact), expected);
    assert.deepEqual(await run(), { ...initial, ...patch });
    if (patch.operation) has(facts(q,"Bank.post"), eq("sent.order.operation","start.payee"));
    if (patch.fee) has(facts(q,"Bank.post"), eq("sent.order.fee","start.gross",{ divisor: 200 }));
    if (patch.gross) has(facts(q,"Bank.post"), eq("sent.order.gross","start.gross",{ shift: 1 }));
  }
});

test("the posted count still equals both readings after switching which reading gets sent", t => {
  const { prove } = setup(t);
  const count = id => prove(variants.find(v => v.id === id).source);
  const p = count("original"), q = count("second-reading");
  for (const b of ["input.units","saved.units"]) has(facts(p, "Inventory.post"), eq("sent.units", b));
  assert.deepEqual(lost(p,q), []);
  assert.deepEqual(lost(q,p), []);
  const one = lost(p,count("one-sided"));
  assert.deepEqual(one.map(c => c.fact), [eq("sent.units","input.units")]);
  assert.equal(one[0].subject, "Matching on Count → Inventory.post");
  assert.match(one[0].text, /Lost proof of sent.units = Count.units/);
});

test("check all simultaneous requests including unknowns and keep text atoms distinct from numbers", t => {
  const { file, prove } = setup(t);
  const source = `module Copies
version 1
external Repo { send readonly read(key: String, n: Int, timeout: Duration) -> Hit | TimedOut }
event { Done }
states v1 { Reading terminal Finished }
machine Copies(key: String, n: Int) uses Repo {
  init() => {
    send Repo.read(key, n, timeout: 1s)
    send Repo.read(key, n + 0, timeout: 1s)
    enter Reading
  }
  state Reading {
    ignore Repo.read::Hit, Repo.read::TimedOut
    on Done => enter Finished
  }
}`;
  const good = prove(source);
  assert.equal(facts(good,"Repo.read").length, 2);
  const changed = prove(source.replace("key, n + 0", 'key + "!", n + 1'));
  assert.deepEqual(changed.outgoing.rows, []);
  assert.equal(lost(good,changed).length, 2);
  assert.deepEqual(changed.outgoing.contexts[0].missing, []);
  // Remove the second projection deliberately. A partial group cannot
  // turn the unchanged first request into an equality on both.
  const plan=inductionPlan(gamma,file);
  const sends=plan.handlers[0].routes[0].sends;
  assert.ok(sends[0].fields["sent.key"] && sends[1].fields["sent.key"]);
  delete sends[1].fields["sent.key"];
  assert.throws(()=>induct(plan),/Decision coverage mismatch/);
  const incomplete=induct(alteredPlan(gamma,file,p=>{delete p.handlers[0].routes[0].sends[1].fields["sent.key"];}));
  assert.deepEqual(incomplete.outgoing.contexts[0].missing,["sent.key"]);
  assert.deepEqual(incomplete.outgoing.rows,[]);
  const atoms = prove(source.replaceAll(/Repo.read\(key, n[^,]*/g, 'Repo.read("zero", 0'));
  assert.deepEqual(atoms.outgoing.rows, []);
});

test("a skipped initializer cannot promote a later equality to every request", t => {
  const { prove } = setup(t);
  const args = Array.from({ length: 32 }, (_,i) => "n" + i + ": Int").join(", ");
  const source = `module Wide
version 1
event { Again }
external Lookup { send readonly read(key: String, timeout: Duration) -> Hit | TimedOut }
states v1 { Reading }
machine Wide(key: String) uses Lookup {
  init(` + args + `) => { send Lookup.read(key + "!", timeout: 2s) enter Reading }
  state Reading {
    on Again => { send Lookup.read(key, timeout: 2s) stay Reading }
    ignore Lookup.read::Hit, Lookup.read::TimedOut
  }
}`;
  const p = prove(source), q = prove(source.replace(args, "").replace('key + "!"', "key"));
  assert.equal(p.outgoing.stats.truncated, 1);
  assert.deepEqual(p.outgoing.rows.map(r => [r.scope, r.event]), [["handler","Again"]]);
  assert.deepEqual(q.outgoing.rows.map(r => r.scope), ["operation"]);
  assert.deepEqual(lost(p,q), []);
  assert.equal(lost(q,p).length, 1);
});

test("two equal request fields, including intentional equality, need an operation-wide proof", async t => {
  const { file, prove } = setup(t);
  const source = `module Routing
version 1
event { Pick { token: String } }
external Desk { send readonly ask(a: String, b: String, timeout: Duration) -> Ready | TimedOut }
states v1 { Idle Pending terminal Done }
machine Routing(id: String) uses Desk {
  init() => enter Idle
  state Idle {
    on Pick(p) => { send Desk.ask(id, p.token, timeout: 1s) enter Pending }
  }
  state Pending {
    ignore Pick
    on Desk.ask::{Ready | TimedOut} => enter Done
  }
}`;
  const issue = async (text, expected) => {
    const p = prove(text);
    const { bindings: { routingMachine: m } } = await compile(gamma, file);
    const db = store();
    try {
      for (const token of ["a","b"]) {
        db.createInstance(m, token, { id: "a" });
        db.dispatchEvent(m, token, { kind: "Pick", payload: { token } });
        const [{ payload }] = db.claimPendingOutbox(token, 0, m.protocol.command);
        assert.deepEqual(payload, { a: "a", b: expected(token) });
      }
    } finally { db.close(); }
    return p;
  };
  assert.deepEqual(shortEqualArguments(await issue(source, token => token)), []);
  const repeated = await issue(source.replace("id, p.token", "id, id"), () => "a");
  assert.deepEqual(shortEqualArguments(repeated), ["Desk.ask · when queued on fresh runs, a and b both equal start.id."]);
  assert.deepEqual(shortEqualArguments({ ...repeated, status: "contradicted" }), []);
  const wrong = structuredClone(repeated);
  wrong.outgoing.proof.requires = "another proof";
  assert.deepEqual(shortEqualArguments(wrong),[]);
  const arithmetic = structuredClone(repeated);
  for (const row of arithmetic.outgoing.rows)
    for (const f of row.facts) if (f.b.startsWith("sent.")) f.shift=1;
  assert.deepEqual(shortEqualArguments(arithmetic),[]);
  const same = prove(source.replace("id, p.token", "p.token, p.token"));
  assert.deepEqual(shortEqualArguments(same), ["Desk.ask · when queued on fresh runs, a and b have the same value."]);
  const mixed = prove(source.replace("ignore Pick", "on Pick(p) => { send Desk.ask(id, id, timeout: 1s) stay Pending }"));
  has(facts(mixed, "Desk.ask"), eq("sent.b","sent.a"));
  assert.deepEqual(shortEqualArguments(mixed), []);
});

test("signed quotient, product and offset equations agree with actual request bodies", async t => {
  const { file, prove } = setup(t);
  const p = prove(`module Arithmetic
version 1
external Unit { send readonly price(part: Int, cost: Int, delta: Int, timeout: Duration) -> Ok | TimedOut }
states v1 { Waiting terminal Done }
machine Arithmetic(n: Int) uses Unit {
  init() => { send Unit.price(n / 10, n * 7, n - 2, timeout: 1s) enter Waiting }
  state Waiting { on Unit.price::{Ok | TimedOut} => enter Done }
}`);
  assert.deepEqual(shortEqualArguments(p), []);
  const rows = facts(p, "Unit.price");
  has(rows, eq("sent.part","start.n",{ divisor: 10 }));
  has(rows, eq("sent.cost","start.n",{ factor: 7 }));
  has(rows, eq("sent.delta","start.n",{ shift: -2 }));
  const { bindings: { arithmeticMachine: m } } = await compile(gamma, file);
  const db = store();
  t.after(() => db.close());
  for (const [n, part] of [[-11,-1],[-10,-1],[-1,0],[0,0],[1,0],[10,1],[11,1]]) {
    db.createInstance(m, String(n), { n });
    const [{ payload }] = db.claimPendingOutbox(String(n), 0, m.protocol.command);
    assert.deepEqual(payload, { part, cost: n * 7, delta: n - 2 });
    for (const fact of rows) assert.equal(inspectFact({ start: { n }, sent: payload }, fact), undefined);
  }
  assert.throws(() => db.createInstance(m, "too-big", { n: Number.MAX_SAFE_INTEGER }), { name: "ArithmeticError" });
});

test("tampering with the equation certificate or the displayed claim fails independently", async t => {
  const { file, dir, prove } = setup(t);
  const p = prove(payout, true);
  const evidence = p.outgoing.proof, script = readFileSync(join(dir, evidence.file), "utf8");
  assert.equal(hash(script), evidence.digest);
  assert.equal(p.proof.digest, evidence.requires);
  const solve = input => {
    const r = spawnSync("z3", ["-in","-smt2"], { input, encoding: "utf8", timeout: 12000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout.trim();
  };
  assert.equal(solve(script), "unsat");
  assert.equal(solve(script.replace("(* 100 ", "(* 99 ")), "sat");
  const out = join(dir, "model");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",out]).status, 0);
  const good = await crosscheck(gamma, file, out, undefined, p);
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.induction.outgoing > 0);
  for (const op of ["Bank.post","Ledger.record"]) {
    const bad = structuredClone(p);
    const sum = facts(bad,op).find(f => f.plus && f.b === "start.gross");
    sum.b = sum.a;
    const r = await crosscheck(gamma, file, out, undefined, bad);
    assert.equal(r.status, "disagreement", r.error);
    const d = r.disagreement;
    assert.equal(d.target, op);
    assert.equal(d.replayed, true);
    assert.equal(d.check, "induction");
    assert.notEqual(d.left + d.other, d.right);
  }
});

test("the lab receives the accession twice, whatever the receipt says", async t=>{
  const { versions } = await import("../auto-holdout/museum/variants.mjs");
  const { file } = setup(t);
  writeFileSync(file,versions.get("H"));
  const r = spawnSync(gamma,["review",file,"--brief"],{encoding:"utf8",timeout:90000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/Lab.lookup · when queued on fresh runs, accession and receipt both equal start.accession/);
  const {bindings:{loanMachine:m}}=await compile(gamma,file);
  const db=store();
  try {
    for (const receipt of ["R1","R2"]) {
      db.createInstance(m,receipt,{accession:"C7",lender:"L",borrower:"B"});
      db.dispatchEvent(m,receipt,{kind:"Decision",payload:{curator:true,conservator:true}});
      db.dispatchEvent(m,receipt,{kind:"HandedOver"});
      db.dispatchEvent(m,receipt,{kind:"CheckedIn",payload:{receipt}});
      const [cmd]=db.claimPendingOutbox(receipt,0,m.protocol.command);
      assert.equal(cmd.kind,"Lab.lookup");
      assert.deepEqual(cmd.payload,{accession:"C7",receipt:"C7"});
    }
  } finally { db.close(); }
});
