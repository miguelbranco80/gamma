// Only the .gamma program goes to the compiler. The expected event orders,
// clocks and outcomes below are independent of the model's diagnostic.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "@gamma/runtime";
import { deadlockReplay, printDeadlock } from "../../compiler/bin/model/deadlock-replay.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const read = name => readFileSync(new URL("../auto-holdout/" + name + ".gamma", import.meta.url), "utf8");

function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-deadlock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma");
  writeFileSync(file, source);
  const { status, stdout } = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
  const report = JSON.parse(stdout);
  assert.equal(status, 1, stdout);
  assert.ok(report.diagnostics.some(d => d.code === "E0807" && /Deadlock/.test(d.message)), stdout);
  assert.ok(report.trace.length);
  return { report, file, replay: (data = report) => deadlockReplay(gamma, file, data) };
}

function display(t, report, run) {
  const lines = [];
  const log = t.mock.method(console, "log", (...args) => lines.push(args.join(" ")));
  try { printDeadlock(report, run); } finally { log.mock.restore(); }
  return lines.join("\n");
}

function stopped(run, states) {
  assert.equal(run.status, "replayed", JSON.stringify(run));
  assert.deepEqual(run.trace.map(s => [s.event, s.state, s.atMs]), states);
  assert.deepEqual(run.final, {
    state: states.at(-1)[1], terminal: false, wake: "Blocked", pending: 0, timers: 0, deferred: [],
    callers: { handled: [], deferred: [], ignored: run.final.callers.ignored },
  });
  assert.ok(run.explored.sqlite > 0);
}

const badge = read("badge");
const ignore = badge.replace("on Press.proof::Ready(text) => { enter Cooling(text) }", "ignore Press.proof::Ready");
const spent = badge.replace("send Press.print(order, text, timeout: 4s)\n      enter Printing(text)", "stay Cooling(text)");

test("an ignored answer settles the only claim, leaving no handled caller input", async t => {
  const { report, replay } = setup(t, ignore);
  const run = await replay();
  stopped(run, [["init", "Rendering", 0], ["Press.proof::Ready", "Rendering", 0]]);
  assert.equal(run.trace[1].ignored, true);
  assert.equal(run.trace[1].input.event.attemptId, run.calls[0].attemptId);
  assert.deepEqual(run.final.callers.ignored, ["Refresh"]);
  const text = display(t, report, run);
  assert.match(text, /L29 ignore Press.proof::Ready → Rendering/);
  assert.match(text, /SQLite replay reached Rendering/);
  assert.match(text, /Ignored caller inputs Refresh/);
  assert.doesNotMatch(text, /Waiting for caller/);
});

test("a consumed timer cannot be replaced by a different event or earlier state", async t => {
  const { report, file, replay } = setup(t, spent);
  const run = await replay();
  stopped(run, [["init", "Rendering", 0], ["Press.proof::Ready", "Cooling", 0], ["Dry", "Cooling", 7000]]);
  assert.equal(run.trace[2].input.event.payload.at, 7000);
  assert.match(display(t, report, run), /Cooling at 7000 ms/);
  for (const change of [{ event: "Refresh" }, { state: "Rendering" }]) {
    const other = structuredClone(report);
    Object.assign(other.trace[1], change);
    assert.equal((await replay(other)).status, "unreplayed");
  }
  writeFileSync(file, spent.replace("stay Cooling(text)", "enter Cooling(text)"));
  const fresh = await replay();
  assert.equal(fresh.status, "unreplayed");
  assert.ok(fresh.gaps.includes("remaining work"));
});

test("a missing retry leaves both loans open after the simulated three-second timeout", async t => {
  const source = read("returns").replace("send Desk.return_item(s.a.code, timeout: 3s)", "");
  const run = await setup(t, source).replay();
  stopped(run, [["init", "First", 0], ["Desk.return_item::TimedOut", "First", 3000]]);
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].timeoutMs, 3000);
  assert.match(run.limits, /Simulated timeouts/);
});

test("the first reply can cancel the other live request, and late delivery does not rescue it", async t => {
  const source = read("checklist").replace("stay Checking(true)", "enter Checking(true)");
  const run = await setup(t, source).replay();
  stopped(run, [["init", "Checking", 0], ["Catalog.exists::Listed", "Checking", 0]]);
  assert.deepEqual(run.calls.map(c => c.attemptId), [1, 2]);
});

const choose = `module Check
version 1
event { Enter { amount: Int } }
states v1 { Waiting Stalled terminal Done }
machine Check() {
  init() => enter Waiting
  state Waiting {
    on Enter(e) => if e.amount / 2 * 2 != 1 { enter Done } else { enter Stalled }
  }
  state Stalled { ignore Enter }
}`;

test("a doubled integer cannot equal one, though the abstract guard may allow it", async t => {
  const { report, replay } = setup(t, choose);
  const run = await replay();
  assert.equal(run.status, "unreplayed");
  assert.equal(run.explored.sqlite, 0);
  assert.equal(run.sample.reached, "Done");
  assert.equal(run.sample.expected, "Stalled");
  assert.equal(run.pathCheck.status,"excluded");
  assert.equal(run.pathCheck.basis,"state");
  assert.match(run.reason,/Source induction excludes Stalled/);
  const text = display(t, report, run);
  assert.match(text, /Enter → Stalled/);
  assert.match(text, /unconfirmed in SQLite/);
  assert.match(text, /reached Done/);
  assert.doesNotMatch(text, /SQLite replay reached/);
});

test("a rare value can be found and replayed in an ordinary build", async t => {
  const direct = await setup(t, choose.replace("e.amount / 2 * 2 != 1", "e.amount != 234395")).replay();
  stopped(direct, [["init", "Waiting", 0], ["Enter", "Stalled", 0]]);
  assert.equal(direct.trace[1].input.event.payload.amount, 234395);
});

test("a computed rare amount reaches the actual stall through a caller event", async t => {
  const real = await setup(t, choose.replace("e.amount / 2 * 2 != 1", "e.amount * 7 + 2 != 86417")).replay();
  stopped(real, [["init", "Waiting", 0], ["Enter", "Stalled", 0]]);
  assert.equal(real.trace[1].input.event.payload.amount, 12345);
});

test("a real stop after 31 days replays beyond the ordinary sample horizon", async t => {
  const { file, report, replay } = setup(t, `module Wait
version 1
states v1 { Waiting }
machine Wait() {
  init() => enter Waiting
  state Waiting after 31d => End { on End => stay Waiting }
}`);
  const run = await replay();
  stopped(run,[["init","Waiting",0],["End","Waiting",31 * 86400000]]);
  assert.equal(run.pathCheck.status,"matched");
  assert.ok(run.gaps.includes("elapsedMs"));
  assert.match(display(t, report, run), /Source conditions suggested/);
  // Independently drive a real runner beyond the sampling horizon.
  const { bindings: { waitMachine } } = await compile(gamma, file);
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(waitMachine, store, {});
  runner.create("a", {});
  now = 31 * 86400000;
  assert.equal((await runner.pump("a")).timersFired, 1);
  assert.equal(runner.getState("a").state.tag, "Waiting");
  assert.equal(runner.wake("a").kind, "Blocked");
});

const service = `module Service
version 1
event { Ping }
states v1 { Live }
machine Service() {
  init() => enter Live
  state Live { ignore Ping }
}`;

test("a model FIFO limit can leave SQLite accepting callers", async t => {
  const { report, replay } = setup(t, service.replace("ignore Ping", "defer Ping"));
  const run = await replay();
  assert.equal(run.status, "caller-wait");
  assert.equal(run.final.wake, "Blocked");
  assert.equal(run.callerQueueLimit, 2);
  assert.deepEqual(run.final.deferred, ["Ping", "Ping"]);
  assert.deepEqual(run.final.callers.deferred, ["Ping"]);
  assert.match(display(t, report, run), /can queue more caller inputs Ping/);
  const other = setup(t, service);
  writeFileSync(other.file, service.replace("ignore Ping", "on Ping => stay Live"));
  const wait = await other.replay();
  assert.equal(wait.status, "caller-wait");
  assert.deepEqual(wait.final.callers.handled, ["Ping"]);
  assert.match(display(t, other.report, wait), /Waiting for caller input Ping/);
  writeFileSync(other.file, "module Service\nversion 1\nstates v1 { terminal Live }\nmachine Service() { init() => enter Live }");
  const done = await other.replay();
  assert.equal(done.status, "unreplayed");
  assert.ok(done.gaps.includes("terminal state"));
});

test("a queued firing left in SQLite precludes an empty-queue finding", async t => {
  const { report, replay } = setup(t, `module Clock
version 1
states v1 { Queue }
machine Clock() {
  init() => enter Queue
  state Queue after 3ms => Bell { defer Bell }
}`);
  const result = await replay();
  assert.equal(result.status, "unreplayed");
  assert.deepEqual(result.final.deferred, ["Bell"]);
  assert.match(display(t, report, result), /Still queued Bell/);
});

test("a queued alarm must replay in the entry transaction, never as a fresh timer", async t => {
  const { report, replay } = setup(t, `module Wake
version 1
event { Open }
states v1 { Waiting Ready Stalled }
machine Wake() {
  init() => enter Waiting
  state Waiting after 3ms => Bell { defer Bell on Open => enter Ready }
  state Ready { on Open => stay Ready on Bell => enter Stalled }
  state Stalled { ignore Open }
}`);
  const run = await replay();
  stopped(run, [["init", "Waiting", 0], ["Bell", "Waiting", 3], ["Open", "Ready", 3], ["Bell", "Stalled", 3]]);
  assert.equal(run.trace[1].deferred, true);
  assert.equal(run.trace[3].phase, "Replay");
  assert.equal(run.trace[3].input, undefined);
  report.trace[3].action = "Step_Ready_Bell";
  assert.equal((await replay()).status, "unreplayed");
});

test("a timer can fire before a later deadline, but it cannot be forced before its own due time", async t => {
  const early = `module Tick
version 1
states v1 { Waiting { deadline: Instant } terminal Done }
machine Tick() {
  init() => enter Waiting { deadline: now + 3ms }
  state Waiting(s) after 2ms => Alarm {
    on Alarm => if now < s.deadline { stay Waiting(s) } else { enter Done }
  }
}`;
  const { file, replay } = setup(t, early);
  stopped(await replay(), [["init", "Waiting", 0], ["Alarm", "Waiting", 2]]);
  writeFileSync(file, early.replace("after 2ms", "after 3ms"));
  const late = await replay();
  assert.equal(late.status, "unreplayed");
  assert.equal(late.pathCheck.status,"excluded");
  assert.equal(late.pathCheck.basis,"path");
  assert.equal(late.sample.atMs, 3);
  assert.equal(late.sample.reached, "Done");
});

test("only the runner can produce an expiry when a request is no longer safe to dispatch", async t => {
  const { replay } = setup(t, `module Claim
version 1
external API { send readonly read(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired }
states v1 { Waiting terminal Done }
machine Claim() uses API {
  init() => { send API.read(timeout: 3ms, safe_until: now + 1s) enter Waiting }
  state Waiting {
    on API.read::{Ok | TimedOut} => enter Done
    on API.read::Expired => stay Waiting
  }
}`);
  const run = await replay();
  stopped(run, [["init", "Waiting", 0], ["API.read::Expired", "Waiting", 1000]]);
  assert.deepEqual(run.calls, []);
});

test("matching generated decisions alone cannot confirm a blocked SQLite instance", async t => {
  const { replay } = setup(t, service);
  t.mock.method(SqliteGammaStore.prototype, "deriveWake", () => ({ kind: "RunnableNow" }));
  const result = await replay();
  assert.equal(result.status, "unreplayed");
  assert.equal(result.explored.matchedSteps, 1);
  assert.equal(result.explored.sqlite, 1);
  assert.match(result.reason, /SQLite can still run/);
});

test("the search cannot bypass a rejecting executable guard", async t => {
  const run = await setup(t, ignore + "\ncontract { enforce check on Press.proof(n) => n != person }\n").replay();
  assert.equal(run.status, "unreplayed");
  assert.ok(run.gaps.includes("ContractError"));
  assert.equal(run.explored.matchedSteps, 0);
});

test("omit unrelated failures and explain missing, unsupported or excessive traces", async t => {
  const { report, file, replay } = setup(t, service);
  const irrelevant = { ...report, diagnostics: [{ code: "E0807", message: "Invariant Something is violated." }] };
  assert.equal(await replay(irrelevant), undefined);
  assert.equal(display(t, irrelevant), "");
  assert.match((await replay({ ...report, trace: [] })).reason, /initial model step/);
  assert.match((await replay({ ...report, assumptions: [{}] })).reason, /assumptions/);
  assert.match((await replay({ ...report, trace: Array(33).fill(report.trace[0]) })).reason, /exceeds/);
  for (const [step, reason] of [[{ action: "ClockAdvancePastSafe" }, /clock/], [{ event: "API.write::UncertainCrash" }, /recovery/]]) {
    const result = await replay({ ...report, trace: [...report.trace, step] });
    assert.equal(result.status, "unreplayed");
    assert.match(result.reason, reason);
  }
  writeFileSync(file, `module Save
version 1
external Store { call save(item: String) -> Stored(String) }
task Save(item: String) -> String uses Store {
  let result: String = await Store.save(item) as Waiting {
    Stored(answer) => resume answer
  }
  return result
}`);
  assert.match((await replay()).reason, /local peer/);
  writeFileSync(file, "invalid source");
  assert.equal((await replay()).status, "unreplayed");
});

test("review distinguishes three stops and never passes an unexplained model result", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-confirm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma");
  for (const [src, status, replay] of [
    [ignore, "failed", "replayed"], [choose, "unverified", "unreplayed"],
    [service.replace("ignore Ping", "defer Ping"), "unverified", "caller-wait"],
  ]) {
    writeFileSync(file, src);
    const result = spawnSync(gamma, ["review", file, "--json"], { cwd: dir, encoding: "utf8", timeout: 90000 });
    assert.ifError(result.error);
    const r = JSON.parse(result.stdout);
    assert.equal(result.status, status === "failed" ? 1 : 2);
    assert.equal(r.status, status, r.error);
    assert.equal(r.evidence.current.status, "counterexample");
    assert.equal(r.evidence.deadlock.status, replay);
    assert.equal(Boolean(r.blocked), status === "unverified");
  }
});

test("one start queues a request and another enters the same state with no work", async t => {
  const app = `module Wait version 1
external Service { send readonly check(timeout: Duration) -> Ready | TimedOut }
states v1 { Waiting terminal Done }
machine Wait(run: Bool) uses Service {
  init() => {
    if run { send Service.check(timeout: 1s) enter Waiting }
    else { enter Waiting }
  }
  state Waiting { on Service.check::{Ready | TimedOut} => enter Done }
}`;
  const { report, replay, file } = setup(t, app);
  assert.equal(report.trace[0].action, "Init");
  const found = await replay();
  stopped(found, [["init", "Waiting", 0]]);
  assert.equal(found.calls.length, 0);
  // The original same-tag trace must no longer replay when every start
  // has pending work, even if the state tag itself hasn't changed.
  writeFileSync(file, app.replace("else { enter Waiting }", "else { send Service.check(timeout: 1s) enter Waiting }"));
  const changed = await replay();
  assert.equal(changed.status, "unreplayed");
  assert.ok(changed.gaps.includes("remaining work"));
  assert.equal(changed.pathCheck.status,"excluded");
  assert.equal(changed.pathCheck.basis,"work");
});
