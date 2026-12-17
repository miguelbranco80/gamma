// One-line controls against executable behavior, independent of companion files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compile } from "../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../runtime/src/index.ts";

const root = resolve(import.meta.dirname, "..");
const gamma = join(root, "compiler/bin/gamma");
const payout = "04-bench/exp4-payments/payout-v2.gamma";
const intro = "04-bench/exp2-payout/intro/payout.gamma";

function mutate(t, file, from, to) {
  const dir = mkdtempSync(join(tmpdir(), "gamma comparison "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = readFileSync(resolve(root, file), "utf8");
  const next = source.replace(from, to);
  assert.notEqual(source, next);
  for (const sibling of ["protocol.gamma", "approval.gamma"]) {
    const input = resolve(root, dirname(file), sibling);
    if (existsSync(input)) copyFileSync(input, join(dir, sibling));
  }
  const result = join(dir, "candidate.gamma");
  writeFileSync(result, next);
  return result;
}

function compare(status, ...args) {
  const result = spawnSync(gamma, ["compare", ...args, "--json"], { cwd: root, encoding: "utf8", timeout: 20000 });
  assert.ifError(result.error);
  assert.equal(result.status, { sampled: 0, changed: 1, unverified: 2 }[status], result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, status);
  assert.deepEqual(report.proven, []);
  return report;
}

test("a fee change shared by implementation and enforcements has a one-step witness", t => {
  const next = mutate(t, payout, "gross / 100", "gross / 50");
  const out = join(dirname(next), "comparison");
  const report = compare("changed", payout, next, "--out", out);
  const { change } = report;
  assert.equal(change.trace.length, 1);
  assert.equal(change.trace[0].init.gross, 100);
  assert.equal(change.path, "pending[0].payload.order.fee");
  assert.equal(change.operation, "Approvals.check");
  assert.deepEqual([change.before, change.after], [1, 2]);
  assert.equal(change.replayed, true);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "report.json"))), report);
  assert.deepEqual(compare("changed", payout, next), report);
  compare("unverified", payout, next, "--out", out);
});

test("private frames, helper extraction and owner guards do not cause executable differences", t => {
  const prior = "04-bench/exp4-payments/payout.gamma";
  const report = compare("sampled", prior, payout, "--require", "views,replies,recovery,local,events,terminal");
  assert.equal(report.before.ignoredEnforcements, 0);
  assert.equal(report.after.ignoredEnforcements, 5);
  assert.deepEqual(report.uncovered.before, {});
  assert.deepEqual(report.uncovered.after, {});
  assert.ok(report.uncovered.bounds.includes("depth"));
  const helper = mutate(t, intro, "states v1", "fn keep(value: String) -> String { value }\n\nstates v1");
  writeFileSync(helper, readFileSync(helper, "utf8").replace("Bank.lookup(id,", "Bank.lookup(keep(id),"));
  compare("sampled", intro, helper, "--require", "all");
  const keyed = "compiler/starter/main.gamma";
  const guarded = mutate(t, keyed, "key == operation && sent == parcel", "key != operation && sent == parcel");
  compare("sampled", keyed, guarded, "--require", "sends");
});

test("an altered recovery ID is also observed by a real SQLite reboot and pump", async t => {
  const next = mutate(t, intro, "on Bank.pay::{TimedOut | UncertainCrash} => {",
    'on Bank.pay::UncertainCrash => { send Bank.lookup("other", timeout: 5s) enter Checking }\n    on Bank.pay::TimedOut => {');
  const { change } = compare("changed", intro, next);
  assert.equal(change.trace[1].event.kind, "Bank.pay::UncertainCrash");
  assert.equal(change.path, "pending[0].payload.id");
  assert.deepEqual([change.before, change.after], [change.trace[0].init.id, "other"]);

  // Use standard builds here. A new boot must recover the abandoned write
  // without feeding the comparison model's synthetic replay into the store.
  for (const [file, expected] of [[intro, change.before], [next, change.after]]) {
    const { bindings: { payoutMachine } } = await compile(gamma, resolve(root, file));
    const dbPath = join(dirname(next), expected + ".sqlite");
    const options = { dbPath, nowMs: () => 0 };
    const first = new SqliteGammaStore({ ...options, bootId: "first" });
    try {
      first.createInstance(payoutMachine, "one", change.trace[0].init);
      assert.equal(first.claimPendingOutbox("one", 0)[0].kind, "Bank.pay");
    } finally { first.db.close(); }
    const second = new SqliteGammaStore({ ...options, bootId: "second" });
    const sent = [];
    try {
      const runner = createRunner(payoutMachine, second, {
        execSend(cmd) { sent.push([cmd.kind, cmd.payload.id]); return { tag: "Missing" }; },
      });
      assert.equal((await runner.pump("one")).abandonedRecovered, 1);
      assert.deepEqual(sent, [["Bank.lookup", expected]]);
    } finally { second.db.close(); }
  }
});

test("the proposal requires an approval, a timer and distinct fields in a typed reply", t => {
  const file = "04-bench/exp7-pi/proposal.gamma";
  const next = mutate(t, file, 'items.first + "," + items.second', 'items.second + "," + items.first');
  const { change } = compare("changed", file, next);
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind), ["Tools.begin::Saved", "Tools.review::Checked", "Approve", "Elapsed"]);
  assert.equal(change.trace.at(-1).atMs, 30);
  assert.equal(change.path, "pending[0].payload.text");
  const clipped = compare("unverified", file, next, "--elapsed-ms", "29", "--require", "timers");
  assert.ok(clipped.uncovered.bounds.includes("elapsedMs"));
  assert.ok(clipped.uncovered.required.includes("timers"));
});

test("an event exactly on the appointment deadline differs before the alarm fires", t => {
  const file = "04-bench/exp6-first-use/appointments/main.gamma";
  const next = mutate(t, file, "now >= deadline", "now > deadline");
  const { change } = compare("changed", file, next);
  assert.deepEqual(change.trace.at(-1), { atMs: 3000, event: { kind: "CheckIn" } });
  assert.equal(change.path, "views.v1.status");
  assert.deepEqual([change.before, change.after], ["no-show", "checked-in"]);
});

test("a reversed publish decision is visible after a synthetic local answer", t => {
  const file = "04-bench/exp5-publish/publish.gamma";
  const next = mutate(t, file, "if decision.accepted", "if !decision.accepted");
  const { change } = compare("changed", file, next);
  assert.equal(change.trace.at(-1).event.kind, "Catalog.publish::Decided");
  assert.equal(change.path, "views.v1.status");
  assert.deepEqual([change.before, change.after], ["Published", "Conflict"]);
});

test("changed input admission and public names have separate witnesses", t => {
  const next = mutate(t, intro, "self > 0", "self >= 100");
  const { change } = compare("changed", intro, next);
  assert.equal(change.path, "accepted");
  assert.deepEqual([change.before, change.after], [true, false]);
  const file = "compiler/starter/machine/main.gamma";
  const renamed = mutate(t, file, /Arrive/g, "Delivered");
  const api = compare("changed", file, renamed);
  assert.equal(api.change.kind, "interface");
  assert.equal(api.explored.steps, 0);
});

test("budgets, omitted classes and unsupported inputs never become a green proof", t => {
  const broken = mutate(t, intro, "states v1", "broken");
  compare("unverified", broken, intro);
  compare("unverified", intro, intro, "--limit", "1");
  compare("unverified", intro, intro, "--require", "timers");
  compare("unverified", intro, intro, "--require", "proof");
  compare("unverified", intro, intro, "--depth", "0");
  compare("unverified", intro, intro, "--require", "all", "--depth", "1");
});

test("a generated equality probe reaches the approval branch in full payout", async t => {
  const file = "04-bench/exp2-payout/payout.gamma";
  const next = mutate(t, file, 'let key = "payout:"', 'let key = "changed:"');
  const report = compare("changed", file, next);
  const { change } = report;
  assert.equal(change.operation, "Bank.bank_payout");
  assert.equal(change.path, "pending[0].payload.key");
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind),
    ["Checks.run_budget::Pass", "Checks.run_compliance::Pass", "Approve"]);
  assert.ok(report.explored.probes > 0);
  assert.equal(change.replayed, true);

  // The same seed set, without equality feedback, misses this change.
  // A required handler prevents a silent success on that smaller search.
  const { compare: run, defaults } = await import("../compiler/bin/model/compare.mjs");
  const flat = await run(gamma, [resolve(root, file), next], { ...defaults, probes: 0, depth: 3 }, ["sends"]);
  assert.equal(flat.status, "unverified");
  assert.ok(flat.uncovered.before.sends.includes("Bank.bank_payout"));
});

test("a buffered event is replayed in the transaction that enters its handler", t => {
  const source = "compiler/starter/machine/main.gamma";
  const file = mutate(t, source, "ignore Collect", "defer Collect");
  writeFileSync(file, readFileSync(file, "utf8").replace("Arrive { shelf: String }\n  Collect", "Collect\n  Arrive { shelf: String }"));
  const next = mutate(t, file, '"Collected"', '"Taken"');
  const { change } = compare("changed", file, next);
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind), ["Collect", "Arrive"]);
  assert.equal(change.path, "views.v1");
  assert.deepEqual([change.before, change.after], ["Collected", "Taken"]);
  const clipped = compare("unverified", file, file, "--replay", "0", "--require", "defer");
  assert.ok(clipped.uncovered.bounds.includes("replay"));
});

test("a reverse calculation finds a changed payment missed even with full handler coverage", async t => {
  const next = mutate(t, intro, "send Bank.pay(id, cents, timeout: 5s)",
    'let account = if cents * 2 == 24690 { "another" } else { id }\n    send Bank.pay(account, cents, timeout: 5s)');
  const report = compare("changed", intro, next, "--require", "all");
  assert.equal(report.change.trace[0].init.cents, 12345);
  assert.equal(report.change.path, "pending[0].payload.id");
  assert.equal(report.change.replayed, true);
  const { compare: run, defaults } = await import("../compiler/bin/model/compare.mjs");
  const flat = await run(gamma, [resolve(root, intro), next], { ...defaults, probes: 0 }, ["all"]);
  assert.equal(flat.status, "sampled");
  assert.deepEqual(flat.uncovered.before, {});
  assert.deepEqual(flat.uncovered.after, {});
  // Covering all named handlers still misses a narrow interval.
  const range = mutate(t, next, "cents * 2 == 24690", "cents * 2 >= 24690 && cents * 2 <= 24690");
  const missed = compare("sampled", intro, range, "--require", "all");
  assert.deepEqual(missed.uncovered.before, {});
  assert.deepEqual(missed.uncovered.after, {});

  // Exercise both variants with ordinary generated functions.
  const args = { id: "I", cents: 12345 };
  const accounts = [];
  for (const file of [intro, next, range]) {
    const { bindings: { payoutMachine: machine } } = await compile(gamma, resolve(root, file));
    machine.protocol.arguments(args);
    const context = machine.extractContext(args);
    const step = machine.init(args, () => 1, 0, context);
    machine.protocol.decision(machine.version, step, context);
    accounts.push(step.outboxCmds[0].payload.id);
  }
  assert.deepEqual(accounts, ["I", "another", "another"]);
});

test("a crash after claim but before the cutoff check is still an uncertain answer", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma late "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = join(dir, "old.gamma");
  const file = `module Cutoff
version 1
external API {
  send apply(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired | UncertainCrash
}
states v1 { InFlight terminal Done terminal Skipped terminal Unknown }
machine Cutoff uses API {
  init() => { send API.apply(timeout: 1s, safe_until: now) enter InFlight }
  state InFlight {
    on API.apply::Ok => enter Done
    on API.apply::TimedOut => enter Unknown
    on API.apply::Expired => enter Skipped
    on API.apply::UncertainCrash => enter Unknown
  }
}`;
  writeFileSync(old, file);
  const changed = mutate(t, old, "UncertainCrash => enter Unknown", "UncertainCrash => enter Skipped");
  const { change } = compare("changed", old, changed);
  assert.equal(change.trace[1].event.kind, "API.apply::UncertainCrash");
  assert.equal(change.replayed, true);
  const { bindings: { cutoffMachine: machine } } = await compile(gamma, old);
  const options = { dbPath: join(dir, "saved.db"), nowMs: () => 100 };
  const first = new SqliteGammaStore({ ...options, bootId: "first" });
  try {
    first.createInstance(machine, "one", {});
    assert.equal(first.claimPendingOutbox("one", 100)[0].safeUntilMs, 100);
  } finally { first.close(); }
  const restart = new SqliteGammaStore({ ...options, bootId: "second" });
  try {
    const runner = createRunner(machine, restart, { execSend() { assert.fail("unexpected send"); } });
    assert.equal((await runner.pump("one")).abandonedRecovered, 1);
    assert.equal(runner.getState("one").state.tag, "Unknown");
  } finally { restart.close(); }
});

function inventory(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-inventory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, "main.gamma");
  writeFileSync(original, `module Inventory
version 1
external Stock {
  send readonly count(units: Nat, timeout: Duration) -> Ready | TimedOut
}
states v1 { Waiting(Nat) terminal Done(Nat) }
machine Inventory(units: Nat) uses Stock {
  init() => {
    send Stock.count(units, timeout: 2s)
    enter Waiting(units)
  }
  state Waiting(n) after 5s => Expire {
    on Expire => enter Done(n)
    on Stock.count::{Ready | TimedOut} => enter Done(n)
  }
}
view v1 -> Nat { Waiting(n) => n Done(n) => 0 }
view v2 -> Int { Waiting(n) => n + 1 Done(n) => n }`);
  const broken = mutate(t, original, "=> n Done", "=> 0 - n Done");
  return { original, broken };
}

test("a failed read preserves the completed decision, pending request, timer and other view", async t => {
  const { original, broken } = inventory(t);
  const report = compare("changed", original, broken, "--enforced");
  const { change } = report;
  assert.equal(change.replayed, true);
  assert.equal(change.path, "views.v1");
  assert.equal(change.readFailure,true);
  assert.deepEqual(change.before, { value: 100 });
  assert.equal(change.after.failed, "ProtocolError");
  assert.match(change.after.message, /expected Nat/);
  assert.deepEqual(report.uncovered.after.views, ["v1"]);
  assert.equal(report.uncovered.after.sends, undefined);
  const reverse = compare("changed", broken, original).change;
  assert.deepEqual([reverse.path, reverse.before, reverse.after], [change.path, change.after, change.before]);

  // Ordinary builds and real SQLite have no comparison hooks.
  for (const file of [original, broken]) {
    const { bindings: { inventoryMachine, inventoryViews } } = await compile(gamma, file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot", nowMs: () => 0 });
    try {
      db.createInstance(inventoryMachine, "one", { units: 100 });
      const { state } = db.getState("one");
      if (file === broken) assert.throws(() => inventoryViews.v1(state), { name: "ProtocolError" });
      else assert.equal(inventoryViews.v1(state), 100);
      assert.equal(inventoryViews.v2(state), 101);
      assert.deepEqual(db.getState("one").state, { tag: "Waiting", value: 100 });
      const [cmd] = db.claimPendingOutbox("one", 0, inventoryMachine.protocol.command);
      assert.deepEqual([cmd.kind, cmd.payload], ["Stock.count", { units: 100 }]);
      assert.equal(db.deriveWake("one").dueAtMs, 5000);
    } finally { db.close(); }
  }
});

test("a read failure cannot hide a real command change or fabricate a timer change", t => {
  const { original, broken } = inventory(t);
  const send = mutate(t, broken, "send Stock.count(units,", "send Stock.count(units + 1,");
  const c = compare("changed", original, send).change;
  assert.deepEqual([c.path, c.operation, c.before, c.after],
    ["pending[0].payload.units", "Stock.count", 100, 101]);
  assert.equal(c.publicChange.path, "views.v1");
  assert.equal(c.publicChange.readFailure,true);
  assert.equal(c.publicChange.after.failed, "ProtocolError");
  const delayed = mutate(t, broken, "after 5s", "after 6s");
  const timer = compare("changed", broken, delayed).change;
  assert.deepEqual([timer.path, timer.before, timer.after], ["timers[0].due", 5000, 6000]);
  assert.equal(timer.publicChange, undefined);
});

test("equal read failures leave the comparison open unless another observation differs", t => {
  const { original, broken } = inventory(t);
  const renamed = mutate(t, broken, /Waiting/g, "Checking");
  assert.match(compare("unverified", broken, renamed).error, /failed to read view v1/);
  const sibling = mutate(t, renamed, "n + 1", "n + 2");
  const second = compare("changed", broken, sibling).change;
  assert.deepEqual([second.path, second.before, second.after], ["views.v2", 101, 102]);
  const divide = mutate(t, original, "n + 1", "n / (n - n)");
  const overflow = mutate(t, original, "n + 1", "n * 9007199254740991");
  const different = compare("changed", divide, overflow).change;
  assert.equal(different.path, "views.v2");
  assert.match(different.before.message, /division by zero/);
  assert.match(different.after.message, /outside the safe integer range/);
  const terminal = mutate(t, original, "Done(n) => 0", "Done(n) => 0 - n");
  const later = compare("changed", original, terminal).change;
  assert.equal(later.trace.at(-1).event.kind, "Expire");
  assert.equal(later.path, "views.v1");
  assert.equal(later.after.failed, "ProtocolError");
});

test("a published record can contain the exact fields of a failed read", t => {
  const { original } = inventory(t);
  const record = mutate(t, original, /view v1 .+/, `type Notice { failed: String, message: String }
view v1 -> Notice {
  Waiting(n) => Notice { failed: "ArithmeticError", message: if n >= 0 { "Gamma / division by zero" } else { "" } }
  Done => Notice { failed: "", message: "" }
}`);
  const divide = mutate(t, record, "n >= 0", "n / (n - n) >= 0");
  const { change } = compare("changed", record, divide);
  assert.equal(change.path, "views.v1");
  assert.deepEqual(change.after, { failed: "ArithmeticError", message: "Gamma / division by zero" });
  assert.deepEqual(change.before, { value: change.after });
});

test("a failed decision or denied send occurs before any public read", async t => {
  const { broken } = inventory(t);
  const rollback = mutate(t, broken, "enter Waiting(units)", "enter Waiting(0 - units)");
  const { change, uncovered } = compare("changed", broken, rollback, "--enforced");
  assert.equal(change.path, "decision");
  assert.equal(change.before, "accepted");
  assert.equal(change.after.failed, "ProtocolError");
  assert.equal(change.publicChange, undefined);
  assert.deepEqual(uncovered.after.views, ["v1", "v2"]);
  assert.match(compare("unverified", rollback, rollback).error, /Both decisions failed/);
  const { bindings: { inventoryMachine } } = await compile(gamma, rollback);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot", nowMs: () => 0 });
  try {
    assert.throws(() => db.createInstance(inventoryMachine, "one", { units: 100 }), { name: "ProtocolError" });
    assert.equal(db.getState("one"), null);
    assert.deepEqual(db.claimPendingOutbox("one", 0, inventoryMachine.protocol.command), []);
  } finally { db.close(); }
  const guarded = mutate(t, broken, /$/, "\ncontract { enforce reject on Stock.count(n) => n == 0 }");
  const admitted = mutate(t, guarded, "n == 0", "n > 0");
  const { change: gate, guardCoverage } = compare("changed", admitted, guarded, "--enforced");
  assert.deepEqual([gate.path, gate.before, gate.after.error], ["enforcement", "accepted", "ContractError"]);
  assert.equal(guardCoverage.before[0].accepted, 1);
  assert.equal(guardCoverage.after[0].rejected, 1);
});
