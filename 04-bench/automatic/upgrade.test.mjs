import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { stripped } from "./bare.mjs";
import { upgrade } from "../../compiler/bin/model/upgrade.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { migrationHistory } from "../../compiler/bin/model/migration-history.mjs";

const root = resolve(import.meta.dirname, "../..");
const compiler = join(root, "compiler/bin/gamma");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-release-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

// Keep every current handler and every current state exactly the same
// between the two programs. Only the path from the old schema can differ.
function files(t, source, migration, extra = "") {
  const dir = scratch(t);
  const pair = ["old.gamma", "new.gamma"].map(name => join(dir, name));
  const schema = source.match(/^states v1 .*$/m)[0];
  const candidate = source.replace("version 1", "version 2").replace(schema, [schema,
    schema.replace("v1", "v2"), "migrate v1 -> v2 {", migration, "}"].join("\n"));
  writeFileSync(pair[0], source);
  writeFileSync(pair[1], candidate + "\n" + extra);
  return pair;
}

function result(command, pair) {
  const run = spawnSync(compiler, [command, ...pair, "--json"], { encoding: "utf8", timeout: 20000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  return JSON.parse(run.stdout);
}

function fresh(pair) {
  assert.equal(result("compat", pair).status, "compatible");
  assert.equal(result("compare", pair).status, "sampled");
  const proof = result("refine", pair);
  assert.equal(proof.status, "proved");
  assert.deepEqual(proof.proven, ["freshDecisionEquivalence"]);
  assert.equal(proof.enforcement, "included");
}

async function difference(pair, options) {
  const report = await upgrade(compiler, pair, options);
  assert.equal(report.status, "changed", JSON.stringify(report));
  assert.deepEqual([report.before.version, report.after.version], [1, 2]);
  assert.equal(report.change.replayed, true);
  assert.deepEqual(report.proven, []);
  return report.change;
}

const binder = `module Binder
version 1
event { Accept Release }
external Records { send file(key: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Waiting { customer: String, invoice: String } Filing terminal Done }
machine Binder(customer: String, invoice: String) uses Records {
  init() => enter Waiting { customer: customer, invoice: invoice }
  state Waiting(order) {
    on Accept => { send Records.file(order.invoice, timeout: 1s) enter Filing }
    on Release => enter Done
  }
  state Filing {
    ignore Accept, Release
    on Records.file::{Saved | TimedOut | UncertainCrash} => enter Done
  }
}
view v1 -> String {
  Waiting | Filing => "Pending"
  Done => "Done"
}`;
const identity = "Waiting(x) => Waiting(x) Filing => Filing Done => Done";
const swap = "Waiting(x) => Waiting { customer: x.invoice, invoice: x.customer } Filing => Filing Done => Done";

test("fresh equality and compatibility both pass, but the first post-upgrade request uses the wrong field", async t => {
  const pair = files(t, binder, swap);
  fresh(pair);
  const change = await difference(pair);
  assert.equal(change.kind, "continuation");
  assert.equal(change.path, "pending[0].payload.key");
  assert.equal(change.operation, "Records.file");
  assert.equal(change.before, change.prefix[0].init.invoice);
  assert.equal(change.after, change.prefix[0].init.customer);
  assert.deepEqual(change.suffix, [{ atMs: 0, event: { kind: "Accept" } }]);

  // No sampler, comparison bridge or input generator in this independent run.
  const [before, after] = await Promise.all(pair.map(async path => (await compile(compiler, path)).bindings));
  for (const [code, expected] of [[before, "Inv-7"], [after, "Ada"]]) {
    const dbPath = join(scratch(t), "ticket.sqlite");
    const first = new SqliteGammaStore({ dbPath, bootId: "first", nowMs: () => 0 });
    first.createInstance(before.binderMachine, "ticket", { customer: "Ada", invoice: "Inv-7" });
    first.close();
    const reopened = new SqliteGammaStore({ dbPath, bootId: "next", nowMs: () => 0 });
    try {
      reopened.upgrade(code.binderMachine);
      assert.equal(code.binderViews.v1(reopened.getState("ticket").state), "Pending");
      const delivered = reopened.dispatchEvent(code.binderMachine, "ticket", { kind: "Accept" });
      assert.equal(code.binderViews.v1(delivered.state), "Pending");
      const [claim] = reopened.claimPendingOutbox("ticket", 0);
      assert.deepEqual(claim.payload, { key: expected });
    } finally { reopened.close(); }
  }
});

test("preserve previous views, allow an additional view and private changes", async t => {
  const pair = files(t, binder, identity.replace("Waiting(x) Filing", 'Waiting { customer: "changed", invoice: x.invoice } Filing'),
    'view v2 -> String { Waiting => "waiting" Filing => "recording" Done => "complete" }');
  const r = await upgrade(compiler, pair);
  assert.equal(r.status, "sampled", r.error);
  assert.deepEqual(r.before.views, ["v1"]);
  assert.deepEqual(r.after.views, ["v1", "v2"]);
  assert.ok(r.explored.claimed && r.explored.terminal && r.explored.continuations);
  assert.deepEqual(r.proven, []);
});

test("an existing runtime rule can reject the migrated request", async t => {
  const source = binder + "\ncontract { enforce key on Records.file(id) => id == invoice }";
  const pair = files(t, source, swap);
  fresh(pair);
  const change = await difference(pair);
  assert.equal(change.path, "execution");
  assert.equal(change.after.error, "ContractError");
  assert.match(change.after.message, /key/);
});

const screening = `module Screening
version 1
external Bank {
  send readonly funds(timeout: Duration) -> Good | TimedOut
  send readonly risk(timeout: Duration) -> Clear | Blocked | TimedOut
  send pay(timeout: Duration) -> Posted | TimedOut | UncertainCrash
}
states v1 { Checking { seen:Bool, pass:Bool } Paying terminal Paid terminal Stopped }
machine Screening uses Bank {
  init() => {
    send Bank.funds(timeout: 10s)
    send Bank.risk(timeout: 10s)
    enter Checking { seen:false, pass:false }
  }
  state Checking(s) {
    on Bank.funds::Good | Bank.risk::Clear => {
      if s.seen {
        if s.pass { send Bank.pay(timeout: 10s) enter Paying } else { enter Stopped }
      } else { stay Checking { seen:true, pass:true } }
    }
    on Bank.risk::Blocked => {
      if s.seen { enter Stopped } else { stay Checking { seen:true, pass:false } }
    }
    on Bank.funds::TimedOut | Bank.risk::TimedOut => enter Stopped
  }
  state Paying {
    on Bank.pay::Posted => enter Paid
    on Bank.pay::{TimedOut | UncertainCrash} => enter Stopped
  }
}
view v1 -> String {
  Checking => "checking"
  Paying => "paying"
  Paid => "paid"
  Stopped => "stopped"
}`;
const carry = "Checking(s) => Checking(s) Paying => Paying Paid => Paid Stopped => Stopped";
const forget = carry.replace("Checking(s) Paying", "Checking { seen:s.seen, pass:s.pass || s.seen } Paying");

test("a failed check is still decisive when its sibling is reclaimed after upgrade", async t => {
  const pair = files(t, screening, forget);
  fresh(pair);
  const whole = await upgrade(compiler, pair, { interruptions: 0 });
  assert.equal(whole.status, "sampled");
  assert.deepEqual(whole.unvisitedStates, []);
  const change = await difference(pair);
  const { settled, reply, outstanding } = change.prefix.at(-1).partial;
  assert.deepEqual([settled.kind, settled.attemptId, settled.claimGen, reply.tag],
    ["Bank.risk", 2, 1, "Blocked"]);
  assert.deepEqual([outstanding.kind, outstanding.attemptId, outstanding.claimGen], ["Bank.funds", 1, 1]);
  assert.deepEqual(change.suffix, [{ atMs: 0, pump: true, replies: [{ tag: "Good" }] }]);
  assert.deepEqual([change.path, change.before, change.after], ["views.v1", "stopped", "paying"]);

  const text = brief({status:"changed", files:pair, evidence:{ upgrade:{ change } }});
  assert.match(text,/Bank\.risk returned Blocked while Bank\.funds was outstanding/);
  assert.match(text,/Replay · Good at 0ms/);

  // Build the old checkpoint independently. Deliver the second claim
  // first, then recover the remaining read on two copies of that row.
  const [old, next] = await Promise.all(pair.map(async file => (await compile(compiler, file)).bindings.screeningMachine));
  const dir = scratch(t), dbPath = join(dir, "old.sqlite");
  const first = new SqliteGammaStore({ dbPath, bootId: "before", nowMs: () => 0 });
  try {
    first.createInstance(old, "ticket", {});
    const [funds, risk] = first.claimPendingOutbox("ticket", 0, old.protocol.command);
    const result = first.dispatchEvent(old, "ticket", {
      kind: "Bank.risk::Blocked", attemptId: risk.attemptId, claimGen: risk.claimGen,
    });
    assert.deepEqual(result.state, { tag: "Checking", value: { seen: true, pass: false } });
    assert.ok(first.ownsClaim(funds));
  } finally { first.close(); }
  for (const machine of [old, next]) {
    const path = join(dir, machine.version + ".sqlite");
    cpSync(dbPath, path);
    const db = new SqliteGammaStore({ dbPath: path, bootId: "after", nowMs: () => 1 });
    try {
      db.upgrade(machine);
      const calls = [];
      const runner = createRunner(machine, db, {
        execEmit() { assert.fail("unexpected emit"); },
        execSend(c) {
          calls.push([c.kind, c.attemptId, c.claimGen]);
          return { tag: c.kind === "Bank.funds" ? "Good" : "Posted" };
        },
      });
      await runner.pumpUntilQuiescent("ticket");
      const expected = [["Bank.funds", 1, 2]];
      if (machine === next) expected.push(["Bank.pay", 3, 1]);
      assert.deepEqual(calls, expected);
      assert.equal(runner.getState("ticket").state.tag, machine === old ? "Stopped" : "Paid");
    } finally { db.close(); }
  }
});

test("restart samples retain old guards and require a live sibling", async t => {
  const identityPair = files(t, screening, carry);
  const unchanged = await upgrade(compiler, identityPair);
  assert.equal(unchanged.status, "sampled", unchanged.error);
  assert.equal(unchanged.explored.interrupted, 3);
  const shallow = await upgrade(compiler, files(t, screening, forget), { depth: 0 });
  assert.equal(shallow.explored.interrupted, 0);
  const rule = "contract { enforce forbid on Bank.risk::Blocked() => false }";
  const guarded = await upgrade(compiler, files(t, screening + "\n" + rule, forget));
  assert.equal(guarded.status, "sampled", guarded.error);
  assert.equal(guarded.explored.interrupted, 2);
  const changed = await difference(files(t, screening, carry, rule));
  assert.equal(changed.path, "execution");
  assert.equal(changed.after.error, "ContractError");
  const cancel = screening.replace("stay Checking { seen:true, pass:false }", "enter Stopped");
  const cancelled = await upgrade(compiler, files(t, cancel, forget));
  assert.equal(cancelled.status, "sampled", cancelled.error);
  assert.equal(cancelled.explored.interrupted, 2);
});

test("a rare first reply must commit before a migration counterexample can count", async t => {
  if (spawnSync("z3", ["--version"]).status !== 0) return t.skip("Z3 required for computed migrations");
  const rare = screening.replace("Clear | Blocked", "Clear | Blocked(Int)")
    .replace("pass:Bool", "pass:Bool, score:Int")
    .replace("pass:false", "pass:false, score:0")
    .replace("pass:true", "pass:true, score:0")
    .replace("risk::Blocked", "risk::Blocked(n)")
    .replace("seen:true, pass:false", "seen:true, pass:false, score:n");
  const edit = carry.replace("Checking(s) Paying", "Checking(s with { pass:s.pass || s.score == 73125 }) Paying");
  async function history(source) {
    const pair = files(t, source, edit);
    const sampled = await upgrade(compiler, pair);
    assert.equal(sampled.status, "sampled", sampled.error);
    assert.ok(sampled.explored.interrupted);
    return migrationHistory(compiler, pair, {
      compatibility: result("compat", pair), proof: result("refine", pair), upgrade: sampled,
    });
  }
  const found = await history(rare);
  assert.equal(found.status, "changed", found.error);
  const { prefix, state, before, after, replayed } = found.change;
  assert.deepEqual(prefix.at(-1).partial.reply, { tag: "Blocked", value: 73125 });
  assert.deepEqual(state.value, { seen: true, pass: false, score: 73125 });
  assert.deepEqual([before, after, replayed], ["stopped", "paying", true]);
  const denied = await history(rare + "\ncontract { enforce prior on Bank.risk::Blocked(n) => n != 73125 }");
  assert.equal(denied.status, "unreplayed");
  assert.equal(denied.explored.checkpoints, 0);
  const hidden = await history(rare.replace("if s.pass", "if false"));
  assert.equal(hidden.status, "private-only");
  assert.equal(hidden.change, undefined);
});

const interrupted = `module Interrupt
version 1
external Mail { send archive(id: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Waiting(String) terminal Done(String) }
machine Interrupt(id: String) uses Mail {
  init() => { send Mail.archive(id, timeout: 1s) enter Waiting(id) }
  state Waiting(saved) {
    on Mail.archive::{Saved | TimedOut} => enter Done("finished")
    on Mail.archive::UncertainCrash => enter Done(saved)
  }
}
view v1 -> String { Waiting(s) => "pending" Done(v) => v }`;

test("an interrupted write changes only when the new boot recovers it", async t => {
  const pair = files(t, interrupted, 'Waiting(s) => Waiting("lost") Done(v) => Done(v)');
  fresh(pair);
  const shallow = await upgrade(compiler, pair, { depth: 0 });
  assert.equal(shallow.status, "sampled");
  assert.ok(shallow.uncovered.includes("depth"));
  assert.equal(shallow.explored.claimed, 0);
  const changed = await difference(pair);
  assert.equal(changed.prefix.at(-1).claim, true);
  assert.deepEqual(changed.suffix, [{ atMs: 0, pump: true, replies: [] }]);
  assert.equal(changed.path, "views.v1");
  assert.equal(changed.after, "lost");

  const [old, next] = await Promise.all(pair.map(async file => (await compile(compiler, file)).bindings));
  const dbPath = join(scratch(t), "claimed.sqlite");
  const first = new SqliteGammaStore({ dbPath, bootId: "first", nowMs: () => 90 });
  first.createInstance(old.interruptMachine, "ticket", { id: "I" });
  assert.equal(first.claimPendingOutbox("ticket", 90).length, 1);
  first.close();
  const reopened = new SqliteGammaStore({ dbPath, bootId: "second", nowMs: () => 91 });
  try {
    reopened.upgrade(next.interruptMachine);
    const runner = createRunner(next.interruptMachine, reopened, {
      execEmit() { assert.fail("unexpected emit"); }, execSend() { assert.fail("a write was redispatched"); },
    });
    assert.equal((await runner.pump("ticket")).abandonedRecovered, 1);
    assert.equal(next.interruptViews.v1(runner.getState("ticket").state), "lost");
  } finally { reopened.close(); }
});

test("a completed ticket's old view is compared immediately at reopen", async t => {
  const pair = files(t, interrupted, 'Waiting(s) => Waiting(s) Done(v) => Done("missing")');
  fresh(pair);
  const changed = await difference(pair);
  assert.equal(changed.kind, "migration");
  assert.equal(changed.path, "views.v1");
  assert.equal(changed.before, "finished");
  assert.equal(changed.after, "missing");
  assert.deepEqual(changed.suffix, []);
});

const alarm = `module Alarm
version 1
event { Continue }
states v1 { Hold(String) Open(String) terminal Done(String) }
machine Alarm(id: String) {
  init() => enter Hold(id)
  state Hold(s) after 10ms => Tick {
    defer Tick
    on Continue => enter Open(s)
  }
  state Open(s) {
    on Tick => enter Done(s)
    ignore Continue
  }
}
view v1 -> String { Hold(x) => "pending" Open(x) => "pending" Done(x) => x }`;

test("the alarm was fired and buffered before upgrade, then replayed on the next caller", async t => {
  const pair = files(t, alarm, 'Hold(s) => Hold("bad") Open(s) => Open(s) Done(v) => Done(v)');
  fresh(pair);
  const changed = await difference(pair, { suffixDepth: 1 });
  assert.equal(changed.prefix.at(-1).atMs, 10);
  assert.equal(changed.prefix.at(-1).pump, true);
  assert.equal(changed.suffix[0].event.kind, "Continue");
  assert.equal(changed.path, "views.v1");
  assert.equal(changed.after, "bad");
});

test("a disposable store mutation that loses pending requests is visible before any continuation", async t => {
  const dir = scratch(t);
  for (const path of ["compiler/bin/model", "runtime/src"]) cpSync(join(root, path), join(dir, path), { recursive: true });
  const file = join(dir, "runtime/src/sqlite-store.ts");
  const original = readFileSync(file, "utf8");
  const marker = 'if (version !== machine.version) this.db.prepare("UPDATE envelopes SET schema_ver';
  const mutation = `if (version !== machine.version) this.db.prepare("UPDATE outbox SET status='Cancelled' WHERE instance_id=?").run(id);\n    `;
  assert.ok(original.includes(marker));
  writeFileSync(file, original.replace(marker, mutation + marker));
  const probe = await import(pathToFileURL(join(dir, "compiler/bin/model/upgrade.mjs")).href);
  const pair = files(t, interrupted, "Waiting(s) => Waiting(s) Done(v) => Done(v)");
  const result = await probe.upgrade(compiler, pair);
  assert.equal(result.status, "changed", result.error);
  assert.equal(result.change.kind, "migration");
  assert.equal(result.change.replayed, true);
  assert.equal(result.change.path, "pending[0]");
  assert.equal(result.change.before.kind, "Mail.archive");
  assert.deepEqual(result.change.after, { absent: true });
});

test("no continuation, incompatible declarations, local peers and unknown options stay unverified", async t => {
  const inert = "module Quiet\nversion 1\nevent { Pulse }\nstates v1 { Idle }\nmachine Quiet { init() => enter Idle state Idle { ignore Pulse } }";
  const quiet = files(t, inert, "Idle => Idle");
  const [a, b] = files(t, binder, identity);
  const peer = join(root, "04-bench/exp4-payments/payout.gamma");
  for (const [files, options, message] of [
    [quiet, {}, /No post-restart/],
    [[b, a], {}, /Incompatible/],
    [[peer, peer], {}, /local peer/],
    [[a, b], { prefixes: -1 }, /Invalid/],
    [[a, b], { dbPath: "existing.sqlite" }, /Invalid/],
  ]) {
    const r = await upgrade(compiler, files, options);
    assert.equal(r.status, "unverified");
    assert.match(r.error, message);
    assert.equal(r.change, undefined);
  }
});

test("a delayed caller can observe a migrated cutoff even when an on-time pump cannot", async t => {
  const cutoff = `module Gate
version 1
event { Arrive }
states v1 { Waiting(Instant) terminal Done(String) }
machine Gate() {
  init() => enter Waiting(now + 10ms)
  state Waiting(limit) after 10ms => TimeUp {
    on TimeUp => enter Done("closed")
    on Arrive => if now >= limit { enter Done("late") } else { enter Done("early") }
  }
}
view v1 -> String { Waiting(s) => "pending" Done(v) => v }`;
  const pair = files(t, cutoff, "Waiting(limit) => Waiting(limit + 1ms) Done(v) => Done(v)");
  fresh(pair);
  const changed = await difference(pair);
  assert.deepEqual(changed.suffix, [{ event: { kind: "Arrive" }, atMs: 10 }]);
  assert.deepEqual([changed.before, changed.after], ["late", "early"]);
});

test("real payout, a migration-only key change and no owner-supplied property", async t => {
  const dir = scratch(t);
  const source = "04-bench/exp2-payout/payout.gamma";
  cpSync(join(root, "04-bench/exp2-payout/approval.gamma"), join(dir, "approval.gamma"));
  for (const guarded of [false, true]) {
    const original = guarded ? readFileSync(join(root, source), "utf8") : stripped(source);
    const schema = original.match(/^states v2 \{[^]*?^\}/m)[0];
    const migration = `migrate v2 -> v3 {
      Checking(s) => Checking(s)
      Draining(s) => Draining(s)
      WaitingApproval(s) => WaitingApproval(s)
      Paying(s) => Paying(s with { key: "bad" })
      Reconciling(s) => Reconciling(s)
      RetryWait(s) => RetryWait(s)
      Paid(v) => Paid(v)
      Rejected(v) => Rejected(v)
      Cancelled => Cancelled
      NeedsReconciliation(v) => NeedsReconciliation(v)
    }`;
    const candidate = original.replace("version 2", "version 3")
      .replace(/^states v1 \{[^]*?^migrate v1 -> v2 \{[^]*?^\}/m, [schema, schema.replace("v2", "v3"), migration].join("\n\n"));
    const paths = ["old", "new"].map(name => join(dir, name + ".gamma"));
    writeFileSync(paths[0], original);
    writeFileSync(paths[1], candidate);
    assert.equal(result("compat", paths).status, "compatible");
    assert.equal(result("refine", paths).status, "proved");
    const report = await upgrade(compiler, paths);
    assert.equal(report.status, "changed", JSON.stringify(report));
    assert.ok(report.explored.probes > 0);
    assert.equal(report.before.enforcements > 0, guarded);
    const { change } = report;
    assert.equal(change.replayed, true);
    assert.equal(change.prefix.at(-1).event.kind, "Approve");
    assert.deepEqual(change.suffix[0].replies, [{ tag: "TimedOut" }]);
    if (guarded) assert.match(change.after.message, /lookup_target/);
    else {
      assert.equal(change.operation, "Bank.bank_lookup");
      assert.equal(change.path, "pending[0].payload.key");
      assert.equal(change.before, "payout:" + change.prefix[0].init.req);
      assert.equal(change.after, "bad");
    }
  }
});
