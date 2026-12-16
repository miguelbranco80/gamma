// Every inferred fact comes from source without a policy or examples.
// Compare selected paths to actual SQLite rows on independently set clocks.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { stripped, invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = "04-bench/exp2-payout/";

function inspect(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, text);
  if (text.includes("approval.gamma")) writeFileSync(join(dir, "approval.gamma"), stripped(payout + "approval.gamma"));
  const verify = (...args) => invoke(dir, gamma, ["verify", file, "--json", ...args]);
  const result = verify("--automatic");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.status, "analyzed");
  assert.equal(data.automatic.omittedContractItems, 0);
  return { ...data.automatic.timing, verify, build: async () => (await compile(gamma, file)).bindings };
}

function worker(t, machine) {
  let now = 100;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(machine, store, {});
  const pending = () => store.claimPendingOutbox("a", now, machine.protocol.command)[0];
  const reply = (cmd, tag) => runner.dispatch("a", {
    kind: cmd.kind + "::" + tag, attemptId: cmd.attemptId, claimGen: cmd.claimGen,
  });
  return { runner, store, pending, reply, at: value => { now = value; } };
}

test("a longer but fixed window is still fixed, only an owner can require six days", t => {
  const src = stripped(payout + "payout.gamma");
  const first = "let safe_until = now + 6d";
  const retry = "safe_until: p.safe_until)";
  const six = 6 * 86400000;
  const original = inspect(t, src);
  const [window] = original.windows;
  assert.equal(window.status, "fixed");
  assert.equal(window.firstOffsetMs, six);
  assert.equal(window.repeatLines.length, 1);
  assert.equal(original.guards[0].status, "unverified"); // backoff and inherited cutoff are independent
  const wide = inspect(t, src.replace(first, "let safe_until = now + 8d"));
  assert.equal(wide.windows[0].status, "fixed");
  assert.equal(wide.windows[0].firstOffsetMs, 8 * 86400000);
  const required = wide.verify("--fixed-window", "Bank.bank_payout=6d");
  assert.equal(required.status, 1);
  assert.equal(JSON.parse(required.stdout).diagnostics[0].code, "E0822");
  for (const mutant of [
    src.replace(retry, "safe_until: now + 6d)"),
    src.replace("enter Reconciling(p)", "enter Reconciling(p with { safe_until: now + 6d })"),
    src.replace("attempts: p.attempts + 1", "attempts: p.attempts + 1, safe_until: now + 6d"),
  ]) {
    const [w] = inspect(t, mutant).windows;
    assert.equal(w.status, "unverified");
    assert.equal(w.firstOffsetMs, six);
    assert.match(mutant.split("\n")[w.gap.line - 1], /send Bank\.bank_payout/);
  }
});

const lease = `module Lease
version 1
external Ops { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired }
states v1 { Fetching { original: Instant } Paused { stamp: Instant } terminal Done }
machine Lease(span: Duration) uses Ops {
  init() => {
    let limit = now + span
    send Ops.fetch(timeout: 5ms, safe_until: limit)
    enter Fetching { original: limit }
  }
  state Fetching(s) {
    on Ops.fetch::TimedOut => { let next = s.original enter Paused { stamp: next } }
    on Ops.fetch::{Ready | Expired} => enter Done
  }
  state Paused(p) after 5ms => Go {
    on Go => {
      send Ops.fetch(timeout: 5ms, safe_until: p.stamp)
      enter Fetching { original: p.stamp }
    }
  }
}`;

test("a dynamic deadline can be proved reused across field renames, never by a repeated local id", async t => {
  for (const [text, status, expected] of [
    [lease, "reused", 200],
    [lease.replace("let next = s.original", "let next = now + span"), "unverified", 210],
  ]) {
    const sample = inspect(t, text);
    const [w] = sample.windows;
    assert.equal(w.status, status);
    assert.equal(w.firstOffsetMs, null);
    const { leaseMachine } = await sample.build();
    const { runner, at, pending, reply } = worker(t, leaseMachine);
    runner.create("a", { span: 100 });
    const first = pending();
    assert.equal(first.safeUntilMs, 200);
    at(110);
    assert.equal(reply(first, "TimedOut").accepted, true);
    at(115);
    const [timer] = runner.store.findDueTimers("a", 115);
    runner.dispatch("a", { kind: timer.name, timerId: timer.timerId });
    assert.equal(pending().safeUntilMs, expected);
  }
});

test("offset equality and eligibility on a tie are different questions", async t => {
  const appointment = stripped("04-bench/exp6-first-use/appointments/main.gamma");
  for (const [text, status, after, comparison, tag] of [
    [appointment, "equal", 3000, ">=", "NoShow"],
    [appointment.replace("after 3s", "after 2s"), "different", 2000, ">=", "Present"],
    [appointment.replace("now >= deadline", "now > deadline"), "equal", 3000, ">", "Present"],
  ]) {
    const sample = inspect(t, text);
    const [guard] = sample.guards;
    assert.deepEqual([guard.status, guard.afterMs, guard.entryOffsetMs, guard.comparison], [status, after, 3000, comparison]);
    const { appointmentMachine } = await sample.build();
    const { runner, at, store } = worker(t, appointmentMachine);
    runner.create("a", {});
    assert.equal(runner.getState("a").state.value, 3100);
    at(100 + after);
    assert.equal(store.findDueTimers("a", 100 + after)[0].dueAtMs, 100 + after);
    // The caller beats the worker even though the timer is already due.
    assert.equal(runner.dispatch("a", { kind: "CheckIn" }).state.tag, tag);
  }
});

const aliases = `module Gate
version 1
event { Submit { other: Instant } Postpone }
states v1 { Open { x: Instant, y: Instant } terminal Done terminal Late }
machine Gate() {
  init() => { let n = 4s enter Open { x: now + n, y: now + 5s } }
  state Open(s) after 4s => Bell {
    on Submit(e) => {
      let row = s
      let at = row.x
      let late = at <= now
      if late { enter Late } else { enter Done }
    }
    on Postpone => stay Open(s)
    on Bell => enter Late
  }
}`;

test("the actual alias and all writes matter, never a matching field name", t => {
  const [x] = inspect(t, aliases).guards;
  assert.deepEqual([x.field, x.comparison, x.status], ["x", ">=", "equal"]);
  const [y] = inspect(t, aliases.replace("row.x", "row.y")).guards;
  assert.deepEqual([y.field, y.entryOffsetMs, y.status], ["y", 5000, "different"]);
  const [changed] = inspect(t, aliases.replace("stay Open(s)", "stay Open(s with { x: now + 4s })")).guards;
  assert.deepEqual([changed.preservedOnStay, changed.status], [false, "unverified"]);
  assert.deepEqual(inspect(t, aliases.replace("row.x", "e.other")).guards, []);
});

test("an earlier timer can retire a pending attempt, but its delivery need not win", async t => {
  const text = stripped("04-bench/exp7-pi/driver/deadline.gamma");
  const sample = inspect(t, text);
  assert.deepEqual(sample.timerRetirements, [
    { state: "Waiting", timer: "Alarm", afterMs: 30, operation: "Api.fetch", timeoutMs: 5000 },
  ]);
  assert.deepEqual(inspect(t, text.replace("enter Expired", "stay Waiting")).timerRetirements, []);
  const { deadlineMachine } = await sample.build();
  for (const first of ["timer", "reply"]) {
    const { runner, at, pending, reply } = worker(t, deadlineMachine);
    runner.create("a", {});
    const cmd = pending();
    assert.equal(cmd.timeoutMs, 5000);
    at(130);
    if (first === "timer") await runner.pump("a");
    assert.equal(reply(cmd, "Ready").accepted, first === "reply");
    assert.equal(runner.getState("a").state.tag, first === "timer" ? "Expired" : "Received");
  }
});

test("same immutable source at every issue is sufficient, the same type is not", t => {
  const src = `module Fixed
version 1
external Ops { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired }
states v1 { Waiting terminal Done }
machine Fixed(a: Instant, b: Instant) uses Ops {
  init() => { send Ops.fetch(timeout: 1s, safe_until: a) enter Waiting }
  state Waiting {
    on Ops.fetch::TimedOut => {
      let copy = a
      send Ops.fetch(timeout: 1s, safe_until: copy)
      enter Waiting
    }
    on Ops.fetch::{Ready | Expired} => enter Done
  }
}`;
  const [common] = inspect(t, src).windows;
  assert.deepEqual([common.status, common.constantSource, common.firstOffsetMs], ["reused", "context a", null]);
  const [other] = inspect(t, src.replace("let copy = a", "let copy = b")).windows;
  assert.deepEqual([other.status, other.constantSource], ["unverified", null]);
});

test("starting a fresh window per job is a review question, not a failed requirement", t => {
  const src = `module Jobs
version 1
event { Begin }
external Ops { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired }
states v1 { Idle Working }
machine Jobs() uses Ops {
  init() => enter Idle
  state Idle {
    on Begin => { send Ops.fetch(timeout: 1s, safe_until: now + 5s) enter Working }
  }
  state Working {
    ignore Begin
    on Ops.fetch::{Ready | TimedOut | Expired} => enter Idle
  }
}`;
  const [w] = inspect(t, src).windows;
  assert.equal(w.status, "unverified");
  assert.deepEqual(w.firstLines, w.repeatLines);
  assert.equal(w.firstOffsetMs, 5000);
  assert.match(w.gap.reason, /clock again/);
});
