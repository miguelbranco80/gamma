// No property, owner policy, witness, or fairness annotation in the fixtures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function inspect(t, source, failure) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-automatic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), source);
  const result = spawnSync(gamma, ["verify", "app.gamma", "--automatic", "--json"],
    { cwd: dir, encoding: "utf8", timeout: 60000 });
  assert.ifError(result.error);
  assert.match(result.stdout, /^\{/, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, failure ? 1 : 0, JSON.stringify(report.diagnostics));
  if (failure) {
    assert.ok(report.diagnostics.some(d => d.code === failure), JSON.stringify(report.diagnostics));
    assert.ok(!report.automatic);
    return;
  }
  assert.equal(report.status, "analyzed");
  assert.deepEqual(report.claims, []);
  assert.equal(report.automatic.openGuards, report.inputCoverage.openGuards.length > 0);
  return report.automatic;
}

const events = e => e.trace.slice(1).map(s => s.event);
const repeat = e => {
  assert.ok(Number.isInteger(e.cycleStart));
  assert.equal(e.trace[e.cycleStart].state, e.trace.at(-1).state);
  return events(e).slice(e.cycleStart);
};

const timer = `module Wake
version 1
event { Reset }
states v1 { Waiting terminal Done }
machine Wake() {
  init() => { enter Waiting }
  state Waiting after 30ms => Elapsed {
    on Reset => { enter Waiting }
    on Elapsed => { enter Done }
  }
}`;

test("timer replacement requires fresh generations and continuous resetting callers", t => {
  const a = inspect(t, timer);
  assert.equal(a.noTerminalRoute, null);
  assert.deepEqual(events(a.timers[0].resetBeforeFiring), ["Reset"]);
  assert.deepEqual(repeat(a.timers[0].postponedForever), ["Reset", "Reset"]);
  assert.deepEqual(repeat(a.fairActiveLoop), ["Reset", "Reset"]);
  assert.equal(a.fairActiveLoopWithoutNewCallers, null);
  const kept = inspect(t, timer.replace("Reset => { enter", "Reset => { stay"));
  assert.equal(kept.timers[0].postponedForever, null);
  assert.equal(kept.fairActiveLoop, null);
  const ticking = inspect(t, timer.replace("Elapsed => { enter Done", "Elapsed => { enter Waiting"));
  assert.ok(ticking.fairActiveLoopWithoutNewCallers);
  assert.deepEqual(ticking.unreached, ["Done"]);
  assert.deepEqual(ticking.noStateExit.tags, ["Waiting"]);
  assert.deepEqual(ticking.noTerminalRoute.tags, ["Waiting"]);
});

test("a single firing can leave a caller wait without rearming", t => {
  const consumed = inspect(t, timer.replace("Elapsed => { enter Done", "Elapsed => { stay Waiting")
    .replace("Reset => { enter Waiting", "Reset => { enter Done"));
  assert.deepEqual(events(consumed.timers[0].consumedInPlace), ["Elapsed"]);
  assert.deepEqual(consumed.callerWaits, ["Waiting"]);
  assert.equal(consumed.noStateExit, null);
  assert.equal(consumed.fairActiveLoop, null);
});

const fetch = `module Reader
version 1
external API { send readonly read(timeout: Duration) -> Ok | TimedOut }
event { Reset }
states v1 { Waiting terminal Done }
machine Reader uses API {
  init() => { send API.read(timeout: 1s) enter Waiting }
  state Waiting {
    on Reset => { send API.read(timeout: 1s) enter Waiting }
    on API.read::Ok => enter Done
    on API.read::TimedOut => enter Done
  }
}`;

test("restarting a call can loop, yet each individual attempt ends", t => {
  const a = inspect(t, fetch);
  const [op] = a.operations;
  assert.deepEqual(op.handledReplies, ["API.read::Ok", "API.read::TimedOut"]);
  assert.deepEqual(events(op.replaceBeforeReply), ["Reset"]);
  assert.equal(op.sameAttemptForever, null);
  assert.deepEqual(repeat(a.fairActiveLoop), ["Reset", "Reset"]);
  assert.equal(a.fairActiveLoopWithoutNewCallers, null);
  const retry = inspect(t, fetch.replace("on Reset", "on API.read::TimedOut")
    .replace("on API.read::TimedOut => enter Done", "on Reset => enter Done"));
  assert.equal(retry.operations[0].replaceBeforeReply, null);
  assert.equal(retry.operations[0].sameAttemptForever, null);
  assert.deepEqual(events(retry.operations[0].cancelBeforeReply), ["Reset"]);
  assert.deepEqual(repeat(retry.fairActiveLoopWithoutNewCallers), ["API.read::TimedOut", "API.read::TimedOut"]);
});

test("ignoring a reply unwinds a call and leaves only a caller wake", t => {
  const a = inspect(t, fetch.replace("on API.read::TimedOut => enter Done", "ignore API.read::TimedOut"));
  assert.deepEqual(a.operations[0].ignoredReplies, ["API.read::TimedOut"]);
  assert.deepEqual(events(a.operations[0].ignore), ["API.read::TimedOut"]);
  assert.deepEqual(a.callerWaits, ["Waiting"]);
  assert.equal(a.operations[0].sameAttemptForever, null);
});

test("a retrying sibling cannot starve a continuously pending remote call", t => {
  const pair = fetch.replace("-> Ok | TimedOut", "-> Ok | TimedOut send readonly other(timeout: Duration) -> TimedOut")
    .replace("enter Waiting }", "send API.other(timeout: 1s) enter Waiting }")
    .replace("on Reset => { send API.read(timeout: 1s) enter Waiting }",
      "ignore Reset\n    on API.other::TimedOut => { send API.other(timeout: 1s) stay Waiting }");
  const a = inspect(t, pair);
  assert.equal(a.fairActiveLoop, null);
  assert.deepEqual(a.ignoredInputs, [{ state: "Waiting", events: ["Reset"] }]);
  const pending = a.operations.find(o => o.operation === "API.read");
  assert.equal(pending.sameAttemptForever, null);
  inspect(t, pair.replace("send API.other(timeout: 1s) stay", "send API.read(timeout: 1s) stay"), "E0804");
});

test("deferred inputs distinguish replay, ignored replay, a terminal queue and waiting indefinitely", t => {
  const source = `module Queue
version 1
event { Save Next Stop }
states v1 { Pending Open terminal Done }
machine Queue() {
  init() => { enter Pending }
  state Pending {
    defer Save
    on Next => enter Open
    on Stop => enter Done
  }
  state Open {
    ignore Save, Next
    on Stop => enter Done
  }
}`;
  const [d] = inspect(t, source).deferred;
  assert.deepEqual(events(d.replayIgnored), ["Save", "Next", "Save"]);
  assert.deepEqual(events(d.atTerminal), ["Save", "Stop"]);
  assert.deepEqual(repeat(d.queuedForeverBeforeTerminal), ["Stutter"]);
  const [handled] = inspect(t, source.replace("ignore Save, Next", "on Save => stay Open\n    ignore Next")).deferred;
  assert.deepEqual(handled.handledIn, ["Open"]);
  assert.equal(handled.replayIgnored, null);
});

test("a caller service need not declare termination and deadlocks still stop TLC", t => {
  const service = `module Service
version 1
event { Ping }
states v1 { Live }
machine Service() {
  init() => { enter Live }
  state Live { on Ping => stay Live }
}`;
  const a = inspect(t, service);
  assert.deepEqual(a.declaredTerminals, []);
  assert.equal(a.noTerminalRoute, null);
  assert.deepEqual(a.noStateExit.tags, ["Live"]);
  assert.deepEqual(a.callerWaits, ["Live"]);
  assert.equal(a.activeSnapshots, 0);
  inspect(t, service.replace("on Ping => stay Live", "ignore Ping"), "E0807");
});

test("local delivery has no built-in fairness and a retained local attempt is different from retry", t => {
  const a = inspect(t, `module Save
version 1
external Store { call save(item: String) -> Stored(String) }
task Save(item: String) -> String uses Store {
  let result: String = await Store.save(item) as Waiting {
    Stored(answer) => resume answer
  }
  return result
}`);
  assert.equal(a.operations[0].local, true);
  assert.deepEqual(repeat(a.operations[0].sameAttemptForever), ["Stutter"]);
  assert.deepEqual(repeat(a.fairActiveLoopWithoutNewCallers), ["Stutter"]);
  assert.equal(a.noTerminalRoute, null);
});

test("unknown input comparisons leave progress conditional on the graph abstraction", t => {
  const a = inspect(t, timer.replace("event { Reset }", "event { Reset { proof: String } }")
    .replace("on Reset => { enter Waiting }", 'on Reset(e) => if e.proof == "ok" { enter Waiting } else { stay Waiting }'));
  assert.equal(a.openGuards, true);
  assert.ok(a.timers[0].postponedForever);
});

test("automatic inspection never counts as an owner check", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-separation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => spawnSync(gamma, ["verify", "app.gamma", "--json", ...args],
    { cwd: dir, encoding: "utf8", timeout: 60000 });
  writeFileSync(join(dir, "app.gamma"), timer);
  assert.equal(JSON.parse(run().stdout).diagnostics[0].code, "E0805");
  writeFileSync(join(dir, "app.gamma"), timer + "\ncontract { invariant wrong: always (in Waiting) }");
  assert.equal(JSON.parse(run().stdout).status, "counterexample");
  writeFileSync(join(dir, "app.outcomes.json"), "invalid companion");
  const inspection = run("--automatic");
  const report = JSON.parse(inspection.stdout);
  assert.equal(inspection.status, 0, inspection.stderr);
  assert.equal(report.status, "analyzed");
  assert.match(report.replay, /--automatic/);
  assert.equal(report.automatic.omittedContractItems, 1);
  assert.equal(report.outcomes, null);
  assert.deepEqual(report.claims, []);
  for (const args of [
    ["--automatic"], ["--policy", "not.policy"], ["--require", "Inv_wrong"],
    ["--outcomes", "other.json"], ["--fixed-window", "Bank.pay=1s"]
  ]) {
    assert.equal(run("--automatic", ...args).status, 2);
  }
});

test("replaying an older timer can reset a fresh clock with the very same name", t => {
  const source = `module Deferred
version 1
event { Next }
states v1 { Hold Open terminal Done }
machine Deferred {
  init() => enter Hold
  state Hold after 10ms => Alarm {
    defer Alarm
    on Next => enter Open
  }
  state Open after 20ms => Alarm {
    on Alarm => enter Open
    on Next => enter Done
  }
}`;
  const report = inspect(t, source);
  const fresh = report.timers.find(r => r.state === "Open");
  assert.deepEqual(report.deferred[0].handledIn, ["Open"]);
  assert.deepEqual(events(fresh.cancelBeforeFiring), ["Next", "Next"]);
  assert.deepEqual(events(fresh.resetBeforeFiring), ["Alarm", "Next", "Alarm"]);
  assert.match(fresh.resetBeforeFiring.trace.at(-1).action, /^Replay_/);
  assert.equal(fresh.postponedForever, null);
  assert.equal(fresh.consumedInPlace, null);
});
