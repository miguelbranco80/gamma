import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ContractError, createRunner, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { compare } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";

const root = resolve(import.meta.dirname, "../..");
const compiler = join(root, "compiler/bin/gamma");
const payments = join(root, "04-bench/exp4-payments");
const read = file => readFileSync(file, "utf8");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guards-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

function pair(t, original, from, to, dir = scratch(t)) {
  const candidate = original.replace(from, to);
  assert.notEqual(candidate, original);
  const files = ["old.gamma", "new.gamma"].map(name => join(dir, name));
  writeFileSync(files[0], original);
  writeFileSync(files[1], candidate);
  return files;
}

function cli(expected, files, ...args) {
  const result = spawnSync(compiler, ["compare", ...files, "--json", ...args], { encoding: "utf8", timeout: 30000 });
  assert.ifError(result.error);
  assert.equal(result.status, { sampled: 0, changed: 1, unverified: 2 }[expected], result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, expected);
  return report;
}

async function active(files, bounds) {
  return compare(compiler, files, bounds, [], { enforced: true });
}

function changed(report, name, operation) {
  assert.equal(report.status, "changed", JSON.stringify(report));
  assert.equal(report.enforcement, "included");
  assert.deepEqual(report.proven, []);
  const { change } = report;
  assert.equal(change.replayed, true);
  assert.equal(change.path, "enforcement");
  assert.equal(change.operation, operation);
  const failure = [change.before, change.after].find(r => r.error);
  assert.equal(failure.error, "ContractError");
  assert.equal(failure.name, name);
  return change;
}

// Independent checks use ordinary builds, real outbox claims and SQLite
// transactions. They don't import the comparison engine's decision model.
function open(t, options = {}) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "first", nowMs: () => 0, ...options });
  t.after(() => db.close());
  return db;
}
const claims = (db, machine, id = "one") => db.claimPendingOutbox(id, 0, machine.protocol.command);
const answer = (db, machine, claim, tag, payload, id = "one") => db.dispatchEvent(machine, id, {
  kind: claim.kind + "::" + tag, attemptId: claim.attemptId, claimGen: claim.claimGen, payload,
});
const rows = db => db.db.prepare("SELECT kind, status FROM outbox ORDER BY attempt_id").all().map(r => [r.kind, r.status]);

test("inverted guard alone and a substituted operation ID both reject before a write reaches SQLite", async t => {
  const starter = read(join(root, "compiler/starter/main.gamma"));
  for (const [from, to, ordinary] of [
    ["key == operation", "key != operation", "sampled"],
    ["Desk.issue(operation, item", 'Desk.issue("other", item', "changed"],
  ]) {
    const files = pair(t, starter, from, to);
    const baseline = cli(ordinary, files);
    assert.equal(baseline.before.ignoredEnforcements, 1);
    assert.equal(baseline.after.ignoredEnforcements, 1);
    if (baseline.change) assert.equal(baseline.change.path, "pending[0].payload.key");
    const output = join(scratch(t), "report");
    const report = cli("changed", files, "--enforced", "--out", output);
    assert.deepEqual(report, JSON.parse(read(join(output, "report.json"))));
    assert.equal(report.before.enforcements, report.after.enforcements);
    assert.equal(report.before.ignoredEnforcements, 0);
    const change = changed(report, "original_parcel", "Desk.issue");
    assert.equal(change.before, "accepted");
    assert.equal(change.trace[1].event.kind, "Desk.check::Ready");
    for (const [i, file] of files.entries()) {
      const { dispatchMachine: machine } = (await compile(compiler, file)).bindings;
      const db = open(t);
      db.createInstance(machine, "one", change.trace[0].init);
      const [claim] = claims(db, machine);
      const ready = () => answer(db, machine, claim, "Ready");
      if (i === 0) {
        ready();
        assert.deepEqual(rows(db), [["Desk.check", "Settled"], ["Desk.issue", "Pending"]]);
      } else {
        assert.throws(ready, ContractError);
        assert.equal(db.getState("one").state.tag, "Checking");
        assert.deepEqual(rows(db), [["Desk.check", "Dispatched"]]);
      }
    }
  }
});

const lanes = `module Audit
version 1
type Label = String
fn agrees(saved: Label, received: Label) -> Bool {
  let original = saved
  original == received
}
external Api { send readonly lookup(id: Label, timeout: Duration) -> Matched(Label) | TimedOut lanes(left, right) }
states v1 { Waiting terminal Done }
machine Audit(left: Label, right: Label) uses Api {
  init() => {
    send Api.lookup.left(left, timeout: 1s)
    send Api.lookup.right(right, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Api.lookup.left::Matched(v) => enter Done
    on Api.lookup.right::Matched(v) => enter Done
    on Api.lookup.left::TimedOut | Api.lookup.right::TimedOut => enter Done
  }
}
contract {
  enforce left_echo on Api.lookup.left::Matched(sent, got) => agrees(sent, got)
  enforce right_echo on Api.lookup.right::Matched(sent, got) => agrees(sent, got)
}
`;

test("the remote answer sees its own pending lane and request through an alias and a pure helper", async t => {
  const files = pair(t, lanes, "right::Matched(sent, got) => agrees(sent, got)", "right::Matched(sent, got) => agrees(sent, got) == false");
  const report = await active(files);
  const change = changed(report, "right_echo", "Api.lookup.right");
  assert.equal(change.trace[1].event.attemptId, 2);
  assert.equal(change.trace[1].event.kind, "Api.lookup.right::Matched");
  assert.equal(report.explored.bothRejected > 0, true);
  const init = { left: "a", right: "b" };
  for (const [i, file] of files.entries()) {
    const { auditMachine: machine } = (await compile(compiler, file)).bindings;
    const db = open(t);
    db.createInstance(machine, "one", init);
    const [left, right] = claims(db, machine);
    assert.equal(left.payload.id, "a");
    assert.equal(right.payload.id, "b");
    const wrong = () => answer(db, machine, right, "Matched", "a");
    if (i === 0) {
      assert.throws(wrong, ContractError);
      assert.deepEqual(rows(db).map(r => r[1]), ["Dispatched", "Dispatched"]);
      assert.equal(answer(db, machine, right, "Matched", "b").state.tag, "Done");
    } else assert.equal(wrong().state.tag, "Done");
  }
  const p = await enforcedProgram(compiler, files[0]);
  const { frame } = advance(p, undefined, { atMs: 0, init });
  assert.throws(() => advance(p, frame, { atMs: 0, event: {
    kind: "Api.lookup.right::Matched", attemptId: 1, claimGen: 1, payload: "a",
  } }), /Missing corresponding pending request/);
});

test("shared guard refusals are counted, diagnostic edits alone are invisible, and a vacuous sample is refused", async t => {
  const renamed = pair(t, lanes, "enforce right_echo", "\n  enforce same_test");
  const report = await active(renamed);
  assert.equal(report.status, "sampled", JSON.stringify(report));
  assert.ok(report.explored.bothRejected > 0);
  assert.ok(report.guardCoverage.before.every(r => r.accepted > 0 && r.rejected > 0));
  const [, never] = pair(t, lanes, "right::Matched(sent, got) => agrees(sent, got)", "right::Matched(sent, got) => false");
  const skipped = await active([never, never]);
  assert.equal(skipped.status, "unverified");
  assert.deepEqual(skipped.uncovered.before.enforcements, ["right_echo"]);
  assert.equal(skipped.change, undefined);
});

const timed = `module Timed
version 1
external Store {
  send save(id: String, timeout: Duration, safe_until: Instant) -> Stored | TimedOut | Expired | UncertainCrash
}
states v1 { Saving terminal Done }
machine Timed(id: String) uses Store {
  init() => { send Store.save(id, timeout: 1s, safe_until: now + 10ms) enter Saving }
  state Saving {
    on Store.save::{Stored | TimedOut | Expired | UncertainCrash} => enter Done
  }
}
contract { enforce exact on Store.save::Expired(sent) => sent == id }
`;

test("expiry at the exact cutoff and crash recovery apply the generated response predicate", async t => {
  for (const tag of ["Expired", "UncertainCrash"]) {
    const expires = tag === "Expired";
    const files = pair(t, timed.replace("::Expired(sent)", "::" + tag + "(sent)"), "sent == id", "sent != id");
    const change = changed(await active(files), "exact", "Store.save");
    assert.equal(change.trace[1].event.kind, "Store.save::" + tag);
    assert.equal(change.trace[1].atMs, expires ? 10 : 0);
    if (expires) {
      const short = cli("unverified", files, "--elapsed-ms", "9", "--enforced");
      assert.deepEqual(short.uncovered.before.enforcements, ["exact"]);
      assert.ok(short.uncovered.bounds.includes("elapsedMs"));
    }
    for (const [i, file] of files.entries()) {
      const { timedMachine: machine } = (await compile(compiler, file)).bindings;
      let now = 0;
      const options = { dbPath: join(scratch(t), "run.sqlite"), nowMs: () => now };
      let db = new SqliteGammaStore({ ...options, bootId: "first" });
      db.createInstance(machine, "one", { id: "abc" });
      if (expires) now = 10;
      else {
        const [claim] = claims(db, machine);
        assert.equal(claim.attemptId, 1);
        db.close();
        db = new SqliteGammaStore({ ...options, bootId: "second" });
      }
      t.after(() => db.close());
      const runner = createRunner(machine, db, { execSend: () => assert.fail("unexpected transport call"), execEmit: assert.fail });
      if (i === 0) {
        const stats = await runner.pump("one");
        assert.equal(stats[expires ? "intentsExpired" : "abandonedRecovered"], 1);
        assert.equal(db.getState("one").state.tag, "Done");
      } else {
        await assert.rejects(runner.pump("one"), ContractError);
        assert.deepEqual(rows(db), [["Store.save", "Dispatched"]]);
      }
    }
  }
});

const replay = `module Replay
version 1
event { Save(String) Open }
external Host { emit log(id: String) }
states v1 { Hold Ready terminal Done }
machine Replay uses Host {
  init() => enter Hold
  state Hold {
    defer Save
    on Open => enter Ready
  }
  state Ready {
    ignore Open
    on Save(v) => { emit Host.log(v) enter Done }
  }
}
contract { enforce accepted on Host.log(value) => value != "" }
`;

test("guard failure in a deferred notification rolls back the opening transition and preserves the saved caller event", async t => {
  const files = pair(t, replay, 'value != ""', 'value == ""');
  const change = changed(await active(files), "accepted", "Host.log");
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind), ["Save", "Open"]);
  for (const [i, file] of files.entries()) {
    const { replayMachine: machine } = (await compile(compiler, file)).bindings;
    const db = open(t);
    db.createInstance(machine, "one", {});
    const saved = db.dispatchEvent(machine, "one", { kind: "Save", payload: "v" });
    assert.ok(saved.deferred);
    const next = () => db.dispatchEvent(machine, "one", { kind: "Open" });
    if (i === 0) assert.equal(next().emits[0].payload.id, "v");
    else assert.throws(next, ContractError);
    assert.equal(db.getState("one").state.tag, i === 0 ? "Done" : "Hold");
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM deferred_inbox").get().n, i);
  }
});

test("a caller checks a local answer against the transferred entry, but a worker needs the real queue", async t => {
  const dir = scratch(t);
  cpSync(join(payments, "protocol.gamma"), join(dir, "protocol.gamma"));
  const files = pair(t, read(join(payments, "payout-v2.gamma")), "proof.posting ==", "proof.posting !=", dir);
  const change = changed(await active(files), "own_receipt", "Ledger.record");
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind),
    ["Approvals.check::Granted", "Bank.post::Posted", "Ledger.record::Recorded"]);
  const worker = join(payments, "writer.gamma");
  const refused = cli("unverified", [worker, worker], "--enforced");
  assert.match(refused.error, /worker queue/);
  assert.equal(refused.explored.steps, 0);
  assert.equal(refused.change, undefined);
  const { writerMachine: writer } = (await compile(compiler, worker)).bindings;
  for (const [i, file] of files.entries()) {
    const { payoutMachine: task } = (await compile(compiler, file)).bindings;
    const db = open(t);
    const queue = db.linkWriter(task, writer, () => true); // isolate the task predicate
    db.createInstance(task, "one", { operation: "op", payee: "P", currency: "CHF", gross: 100 });
    answer(db, task, claims(db, task)[0], "Granted", "permit");
    answer(db, task, claims(db, task)[0], "Posted", "post");
    const batch = queue.flush();
    assert.ok(batch);
    answer(db, writer, claims(db, writer, batch)[0], "Submitted", undefined, batch);
    const [watch] = claims(db, writer, batch);
    const finish = () => answer(db, writer, watch, "Confirmed", { operation: "op", posting: "post", entry: "entry" }, batch);
    if (i === 0) finish();
    else assert.throws(finish, ContractError);
    assert.equal(db.getState("one").state.tag, i === 0 ? "Returned" : "Recording");
    assert.equal(db.getState(batch).state.tag, i === 0 ? "Complete" : "Watching");
  }
});

// A broken host can bypass the very check the decision comparison assumes.
// Remove the actual reply validator on a disposable runtime copy, then
// supply the other lane's answer with the right claim generation.
test("an altered host can violate the generated answer check", async t => {
  const dir = scratch(t);
  const runtime = join(dir, "runtime");
  cpSync(join(root, "runtime/src"), runtime, { recursive: true });
  const store = join(runtime, "sqlite-store.ts");
  const original = read(store);
  const altered = original.replace(/^\s*machine\.protocol\?\.exchange\(kind!, payload, ctx,.*$/m, "");
  assert.notEqual(altered, original);
  writeFileSync(store, altered);
  const entry = join(dir, "subject.gamma");
  writeFileSync(entry, lanes);
  const url = pathToFileURL(join(runtime, "index.ts")).href;
  const { auditMachine: machine } = (await compile(compiler, entry, url)).bindings;
  const { SqliteGammaStore: ChangedStore } = await import(url);
  const db = new ChangedStore({ dbPath: ":memory:", bootId: "first", nowMs: () => 0 });
  t.after(() => db.close());
  db.createInstance(machine, "one", { left: "a", right: "b" });
  const [, right] = claims(db, machine);
  assert.equal(answer(db, machine, right, "Matched", "a").state.tag, "Done");
});

const delayed = `module Delayed
version 1
external Notice { emit ready(order: String) }
states v1 { Waiting terminal Done }
machine Delayed(order: String) uses Notice {
  init() => enter Waiting
  state Waiting after 10ms => Wake {
    on Wake => { emit Notice.ready(order) enter Done }
  }
}
contract { enforce same_order on Notice.ready(sent) => sent == order }
`;

test("a timer triggers a checked emission and a failed transaction does not consume the alarm", async t => {
  const files = pair(t, delayed, "sent == order", "sent != order");
  const change = changed(await active(files), "same_order", "Notice.ready");
  assert.equal(change.trace[1].event.kind, "Wake");
  assert.equal(change.trace[1].atMs, 10);
  for (const [i, file] of files.entries()) {
    const { delayedMachine: machine } = (await compile(compiler, file)).bindings;
    let now = 0;
    const store = open(t, { nowMs: () => now });
    const seen = [];
    const runner = createRunner(machine, store, { execSend: assert.fail, execEmit(cmd) { seen.push(cmd.payload.order); } });
    runner.create("one", { order: "parcel" });
    now = 9;
    assert.equal((await runner.pump("one")).timersFired, 0);
    now++;
    if (i === 0) assert.equal((await runner.pump("one")).timersFired, 1);
    else await assert.rejects(runner.pump("one"), ContractError);
    assert.deepEqual(seen, i === 0 ? ["parcel"] : []);
    assert.equal(store.findDueTimers("one", now).length, i);
  }
});
