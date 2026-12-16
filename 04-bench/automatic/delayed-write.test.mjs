// Expected histories are independent of the search. No policies, examples
// or adapter code accompany these programs in the isolated directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { invoke, stripped } from "./bare.mjs";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");
const intro = stripped("04-bench/exp2-payout/intro/payout.gamma");
const archive = stripped("04-bench/exp6-first-use/files/main.gamma");

function fresh(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-delay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), source);
  if (source.includes('use "./approval.gamma"'))
    writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  return dir;
}

function run(t, source, review = false) {
  const dir = fresh(t, source);
  const args = review ? ["review", "app.gamma", "--recover"] : ["recover", "app.gamma"];
  const p = invoke(dir, gamma, [...args, "--out", "reports"]);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  const report = JSON.parse(readFileSync(join(dir, "reports/report.json")));
  const r = review ? report.evidence.recovery : report;
  assert.equal(r.status, "sampled");
  const samples = [];
  for (const c of r.cases) for (const o of c.recovery.outcomes) {
    const d = o.delayedOriginal;
    if (!d) continue;
    assert.ok(o.reason === "terminal" || (o.reason === "waiting" && d.nextWriteStep !== null));
    assert.equal(c.cut, "before-write");
    assert.equal(c.recovery.transportCopy, undefined);
    assert.deepEqual(d.recordsAtRead, []);
    const read = o.trace[d.readStep], answer = o.trace[d.answerStep];
    assert.equal(read.readonly, true);
    assert.equal(answer.event, read.send + "::" + read.reply.tag);
    assert.ok(c.interrupted.attemptId < read.attemptId);
    const later = d.nextWriteStep === null ? null : o.trace[d.nextWriteStep];
    samples.push({ c, o, read, answer, later, after: d.recordsAfterArrival });
  }
  return { samples, text: p.stdout, r };
}

test("the workflow can finish before the first debit, without a retry or transport copy", t => {
  const { samples, text, r } = run(t, intro, true);
  assert.equal(samples.length, 1);
  const [{ c, o, read, answer, later, after }] = samples;
  assert.deepEqual(c.saved.writes, []);
  assert.deepEqual(read.payload, { id: c.args.id });
  assert.equal(answer.event, "Bank.lookup::Missing");
  assert.equal(later, null);
  assert.equal(o.state.tag, "NeedsReview");
  assert.deepEqual(o.writes, []);
  assert.deepEqual(after, [{ kind: "Bank.pay", payload: c.args, ordinary: 1, idempotent: 1 }]);
  assert.deepEqual(r.programRepeats, []);
  assert.equal(r.cases.find(c => c.cut === "after-write").recovery.transportCopy.ordinary, 2);
  assert.match(text, /Kept Bank\.pay #1 in transit through restart\. Empty Bank log at the read/);
  assert.match(text, /Bank\.lookup::Missing → NeedsReview \(finished\)/);
  assert.match(text, /Original arrives once · ordinary records 0 → 1, exact deduplication 0 → 1/);
});

test("a new payment gets there first while the original is still in transit", t => {
  const { samples, text } = run(t, stripped("04-bench/exp2-payout/payout.gamma"));
  const { c, o, read, answer, later, after } = samples.find(s => s.o.state.tag === "Paid");
  assert.deepEqual(o.trace.filter(t => t.event).map(t => t.event),
    ["Bank.bank_payout::UncertainCrash", "Bank.bank_lookup::NotFound", "RetryNow", "Bank.bank_payout::Paid"]);
  assert.equal(later.atMs - answer.atMs, 5000);
  assert.equal(read.payload.key, "payout:" + c.args.req);
  assert.equal(read.payload.key, c.interrupted.payload.key);
  assert.ok(read.attemptId < later.attemptId);
  assert.deepEqual(later.payload, c.interrupted.payload);
  assert.equal(later.payload.amount, c.args.amount);
  assert.equal(later.repeat, false);
  const before = o.writes.filter(w => w.kind === "Bank.bank_payout");
  assert.deepEqual(before, [{ kind: "Bank.bank_payout", payload: later.payload, ordinary: 1, idempotent: 1 }]);
  assert.deepEqual(after, [{ ...before[0], ordinary: 2 }]);
  assert.match(text, /NotFound → RetryNow → Bank\.bank_payout #\d+ \(same payload\)/);
  assert.match(text, /ordinary records 1 → 2, exact deduplication 1 → 1/);
});

test("a delayed publication and its replacement differ by one field", t => {
  const original = run(t, archive);
  const both = original.samples.find(s => s.o.state.tag === "Archived");
  assert.equal(both.answer.event, "Vault.lookup::Absent");
  assert.equal(both.read.payload.ticket, both.c.args.id);
  assert.deepEqual(both.after, [{ kind: "Vault.publish", payload: both.c.interrupted.payload,
    ordinary: 2, idempotent: 1 }]);
  const mutant = archive.replace("on Vault.lookup::Absent => {\n      send Vault.publish(id, data,",
    'on Vault.lookup::Absent => {\n      send Vault.publish(id, data + "!",');
  assert.notEqual(mutant, archive);
  const changed = run(t, mutant);
  const { c, later, after } = changed.samples.find(s => s.o.state.tag === "Archived");
  assert.equal(later.payload.body, c.args.data + "!");
  assert.equal(c.interrupted.payload.body, c.args.data);
  assert.deepEqual(after, [later.payload, c.interrupted.payload].map(payload =>
    ({ kind: "Vault.publish", payload, ordinary: 1, idempotent: 1 })));
  assert.match(changed.text, /different payload/);
  assert.match(changed.text, /exact deduplication 1 → 2/);
});

test("directly retrying has no intervening read to show", t => {
  const mutant = intro.replace("send Bank.lookup(id, timeout: 5s)\n      enter Checking",
    "send Bank.pay(id, cents, timeout: 5s) enter Paying");
  assert.notEqual(mutant, intro);
  const { samples, text, r } = run(t, mutant);
  assert.deepEqual(r.programRepeats.map(w => w.operation), ["Bank.pay"]);
  assert.deepEqual(samples, []);
  assert.doesNotMatch(text, /in transit/);
});

test("changing lanes is still a second write. A different service cannot supply the read", t => {
  const source = `module Parcel
version 1
external Courier {
  send ship(id: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash lanes(a,b)
  send readonly poll(id: String, timeout: Duration) -> Later | TimedOut
}
event { Sign }
states v1 { Sending Asking Retrying Desk terminal Signed }
machine Parcel(id: String) uses Courier {
  init() => { send Courier.ship.a(id, timeout: 1s) enter Sending }
  state Sending {
    ignore Sign
    on Courier.ship.a::{Ok | TimedOut} => enter Desk
    on Courier.ship.a::UncertainCrash => { send Courier.poll(id, timeout: 1s) enter Asking }
  }
  state Asking {
    ignore Sign
    on Courier.poll::Later => { send Courier.ship.b(id, timeout: 1s) enter Retrying }
    on Courier.poll::TimedOut => enter Desk
  }
  state Retrying {
    ignore Sign
    on Courier.ship.b::{Ok | TimedOut | UncertainCrash} => enter Desk
  }
  state Desk { on Sign => enter Signed }
}
`;
  const { samples, text } = run(t, source);
  const [sample] = samples;
  assert.equal(sample.c.kind, "Courier.ship.a");
  assert.equal(sample.o.reason, "waiting");
  assert.equal(sample.later.send, "Courier.ship.b");
  assert.deepEqual(sample.after, [{ kind: "Courier.ship", payload: sample.c.args, ordinary: 2, idempotent: 1 }]);
  assert.match(text, /Courier\.ship\.b::Ok → Desk \(waiting\)/);
  const other = source.replace("send readonly poll", "} external Other { send readonly poll")
    .replaceAll("Courier.poll", "Other.poll").replace("uses Courier", "uses Courier, Other");
  assert.deepEqual(run(t, other).samples, []);
});

test("a second transport delivery in the probe invalidates the evidence", t => {
  const dir = fresh(t, intro);
  for (const path of ["compiler/bin", "runtime/src"]) cpSync(join(root, path), join(dir, path), { recursive: true });
  const path = join(dir, "compiler/bin/model/delayed-write.mjs");
  const code = readFileSync(path, "utf8");
  const mutant = code.replace("const duplicate = peer.accept(claim);",
    "const duplicate = peer.accept(claim); peer.accept(claim);");
  assert.notEqual(mutant, code);
  writeFileSync(path, mutant);
  const p = invoke(dir, process.execPath, ["compiler/bin/recover.mjs", gamma, "app.gamma", "--json"]);
  assert.equal(p.status, 1);
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, "failed");
  assert.match(report.message, /Delayed original was lost, copied or changed/);
});

// Cross-check the hypothetical reply against a real adapter. The ordinary
// introductory demo records the debit just before dying. Here its first
// attempt leaves only a message in the transport. Keep the SQLite lookup
// and receipt logic from that demo, independent of recovery.mjs.
test("a real lookup truthfully returns Missing before a delayed debit lands", t => {
  const retry = intro.replace("enter NeedsReview", "send Bank.pay(id, cents, timeout: 5s) enter Paying");
  const demo = readFileSync(join(root, "04-bench/exp2-payout/intro/worker.mjs"), "utf8");
  const worker = 'import { writeFileSync } from "node:fs";\n' + demo
    .replace("async pay({ id, cents }) {", `async pay({ id, cents }) {
      if (firstBoot) {
        writeFileSync("flight.json", JSON.stringify({ id, cents }));
        process.kill(process.pid, "SIGKILL");
      }`)
    .replace("client.runner.pump(id)", "client.runner.pumpUntilQuiescent(id)");
  for (const [source, deduplicate] of [[intro, false], [retry, false], [retry, true]]) {
    const dir = fresh(t, source);
    assert.equal(invoke(dir, gamma, ["build", "app.gamma", "generated.ts", "--local"]).status, 0);
    writeFileSync(join(dir, "worker.mjs"), worker);
    const boot = mode => spawnSync(process.execPath, ["worker.mjs", mode],
      { cwd: dir, timeout: 20000, encoding: "utf8" });
    const killed = boot("first");
    assert.ifError(killed.error);
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const { id, cents } = JSON.parse(readFileSync(join(dir, "flight.json")));
    assert.deepEqual([id, cents], ["order-7", 4200]);
    const db = new DatabaseSync(join(dir, "bank.sqlite"));
    try {
      const rows = () => db.prepare("SELECT id, cents FROM debits ORDER BY rowid").all()
        .map(r => [r.id, r.cents]);
      assert.deepEqual(rows(), []);
      if (deduplicate) db.exec("CREATE UNIQUE INDEX on_order ON debits(id)");
      const reopened = boot("restart");
      assert.equal(reopened.status, 0, reopened.stderr);
      const result = JSON.parse(reopened.stdout);
      assert.deepEqual(result.steps[0], ["Bank.pay::UncertainCrash", "Checking"]);
      assert.deepEqual(result.steps[1], ["Bank.lookup::Missing", source === retry ? "Paying" : "NeedsReview"]);
      assert.equal(result.after.tag, source === retry ? "Paid" : "NeedsReview");
      assert.deepEqual(rows(), source === retry ? [[id, cents]] : []);
      db.prepare("INSERT OR IGNORE INTO debits VALUES (?, ?)").run(id, cents);
      assert.deepEqual(rows(), Array(source === retry && !deduplicate ? 2 : 1).fill([id, cents]));
    } finally { db.close(); }
  }
});
