import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const delivery = `module Delivery
version 1
external API { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired }
states v1 { Waiting terminal Done terminal Skipped }
machine Delivery uses API {
  init() => { send API.fetch(timeout: 1s, safe_until: now + 1s) enter Waiting }
  state Waiting {
    on API.fetch::Ok | API.fetch::TimedOut => enter Done
    on API.fetch::Expired => enter Skipped
  }
}
contract { liveness finishes: always (in Waiting ~> is_terminal) witness expired: in Skipped }`;

test("every automatic delivery has a matching reply in the remote interface", t => {
  const { verify } = project(t);
  const noCutoff = delivery.replace(", safe_until: Instant", "").replace(", safe_until: now + 1s", "");
  const missing = delivery.replace(" | Expired", "").replace("on API.fetch::Expired => enter Skipped", "");
  const payload = delivery.replace("readonly ", "").replace("| Expired", "| Expired | UncertainCrash(String)")
    .replace("on API.fetch::Expired", "on API.fetch::UncertainCrash => enter Done\n    on API.fetch::Expired");
  for (const [source, detail] of [
    [missing, "safe_until"], [noCutoff, "Expired"],
    [delivery.replace("| Expired", "| Expired(String)"), "::Expired"],
    [delivery.replace("| TimedOut", "| TimedOut(Int)"), "::TimedOut"],
    [payload, "::UncertainCrash"],
    [delivery.replace("timeout: Duration", "timeout: Bool"), "timeout"],
    [delivery.replace("safe_until: Instant", "safe_until: String"), "safe_until"],
  ]) {
    const { report } = verify(source, null, "invalid");
    assert.ok(report.diagnostics.some(d => d.line === 3 && d.code === "E0320" && d.message.includes(detail)), detail);
    assert.equal(report.distinctStates, null);
  }
  for (const value of ["0ms", "-1", "25d", "2147483647 + 1"]) {
    const { report } = verify(delivery.replace("timeout: 1s", "timeout: " + value), null, "invalid");
    assert.ok(report.diagnostics.some(d => d.code === "E0321" && d.line === 6), value);
  }
});

test("reopening a pending request at the exact cutoff delivers Expired and skips the adapter", async t => {
  const { verify, build, dir } = project(t);
  const { report, out } = verify(delivery, null, "bounded");
  assert.equal(report.projection.cutoff, null);
  assert.deepEqual(report.projection.expiry.independent, ["API.fetch"]);
  assert.doesNotMatch(readFileSync(join(out, "Delivery.tla"), "utf8"), /past_safe_until|ClockAdvancePastSafe/);
  assert.equal(report.witnesses[0].trace.at(-1).event, "API.fetch::Expired");
  const { deliveryMachine: m } = await build();
  for (const offset of [-1, 0, 1]) {
    let now = 97, calls = 0;
    const open = bootId => new SqliteGammaStore({ dbPath: join(dir, offset + ".db"), bootId, nowMs: () => now });
    const first = open("before");
    try { first.createInstance(m, "test", {}); } finally { first.close(); }
    now += 1000 + offset;
    const s = open("after");
    try {
      const r = createRunner(m, s, { execEmit() {}, async execSend() { calls++; return { tag: "Ok" }; } });
      const stats = await r.pump("test");
      assert.equal(r.getState("test").state.tag, offset < 0 ? "Done" : "Skipped");
      assert.equal(stats.intentsExpired, Number(offset >= 0));
      assert.equal(calls, Number(offset < 0));
      assert.equal((await r.pump("test")).intentsDispatched, 0);
    } finally { s.close(); }
  }
});

test("a terminal-only program needs no clock or fictitious trace input", t => {
  const { verify } = project(t);
  const { report, out } = verify(`module Finished
version 1
states v1 { terminal Done }
machine Finished { init() => enter Done }
contract { witness starts_done: is_terminal }`, null, "bounded");
  assert.equal(report.distinctStates, 1);
  assert.deepEqual(report.weakFairness, []);
  assert.match(readFileSync(join(out, "Finished.tla"), "utf8"), /StepForEvent\(ev\) ==\s+FALSE/);
});

function runtime(t, machine) {
  let now = 1000, calls = 0;
  const s = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fresh", nowMs: () => now });
  t.after(() => s.close());
  const runner = createRunner(machine, s, {
    execEmit() {},
    async execSend() { calls++; return { tag: "TimedOut" }; },
  });
  runner.create("r", {});
  return {
    state: () => runner.getState("r").state,
    at(ms, kind) {
      assert.ok(ms >= now);
      now = ms;
      if (kind) assert.ok(runner.dispatch("r", { kind }).accepted);
    },
    pump: () => runner.pump("r"),
    calls: () => calls,
  };
}

const renew = `module Renew
version 1
external API { send readonly fetch(timeout: Duration, safe_until: Instant) -> TimedOut | Expired }
event { Extend Check Start }
states v1 { Active { deadline: Instant } Waiting terminal Fresh terminal Late }
machine Renew uses API {
  init() => enter Active { deadline: now + 10s }
  state Active(s) {
    on Extend => if now >= s.deadline {
      stay Active { deadline: now + 10s }
    } else { enter Late }
    on Check => if now < s.deadline { enter Fresh } else { enter Late }
    on Start => { send API.fetch(timeout: 1s, safe_until: s.deadline) enter Waiting }
  }
  state Waiting {
    ignore Extend
    ignore Check
    ignore Start
    on API.fetch::TimedOut | API.fetch::Expired => enter Late
  }
}
contract { invariant cannot_reset: always (seen(Extend) ==> !in Fresh) }`;

test("renewing an expired field makes a new future comparison possible on stay", async t => {
  const { verify, build } = project(t);
  const { report } = verify(renew, null, "counterexample");
  assert.equal(report.claims[0].status, "violated");
  assert.deepEqual(report.trace.map(s => s.event ?? s.action), ["init", "ClockAdvancePastSafe", "Extend", "Check"]);
  assert.equal(report.trace.at(-1).state, "Fresh");
  assert.deepEqual(report.trace.map(s => s.pastCutoff), [false, true, false, undefined]);
  const r = runtime(t, (await build()).renewMachine);
  assert.equal(r.state().value.deadline, 11000);
  r.at(11000, "Extend");
  assert.equal(r.state().value.deadline, 21000);
  r.at(11001, "Check");
  assert.equal(r.state().tag, "Fresh");

  const carry = renew.replace("stay Active { deadline: now + 10s }", "let old = s stay Active(old)");
  verify(carry, null, "bounded");
  const due = renew.replace("stay Active { deadline: now + 10s }", "stay Active { deadline: now }");
  verify(due, null, "bounded");
});

const split = `module Split
version 1
external API { send readonly fetch(timeout: Duration, safe_until: Instant) -> TimedOut | Expired }
states v1 { Active { deadline: Instant } terminal Early terminal Late }
machine Split uses API {
  init() => {
    let first = now + 1s
    send API.fetch(timeout: 1s, safe_until: first)
    enter Active { deadline: now + 10s }
  }
  state Active(s) {
    on API.fetch::TimedOut => {
      send API.fetch(timeout: 1s, safe_until: s.deadline)
      stay Active(s)
    }
    on API.fetch::Expired =>
      if now < s.deadline { enter Early } else { enter Late }
  }
}
contract { invariant same_deadline: always (!in Early) }`;

test("expiry compares the queued cutoff, which can differ from a saved field", async t => {
  const { verify, build } = project(t);
  const { report } = verify(split, null, "counterexample");
  assert.deepEqual(report.projection.expiry.independent, ["API.fetch"]);
  assert.deepEqual(report.trace.map(s => s.event), ["init", "API.fetch::Expired"]);
  const r = runtime(t, (await build()).splitMachine);
  assert.equal(r.state().value.deadline, 11000);
  r.at(2000);
  assert.equal((await r.pump()).intentsExpired, 1);
  assert.equal(r.calls(), 0);
  assert.equal(r.state().tag, "Early");

  const same = split.replace("deadline: now + 10s", "deadline: first");
  assert.deepEqual(verify(same, null, "bounded").report.projection.expiry.linked, ["API.fetch"]);
  const fair = split.replace("contract {", "contract { fair API.fetch::Expired");
  assert.ok(verify(fair, null, "unverified").report.diagnostics.some(d => d.code === "E0821"));
});

test("two opaque expressions on one line need distinct bindings", t => {
  const { verify } = project(t);
  const args = split.replace("init()", "init(a: Duration, b: Duration)")
    .replace("let first = now + 1s", "let first = now + a let second = now + b")
    .replace("deadline: now + 10s", "deadline: second");
  verify(args, null, "counterexample");
  const alias = args.replace("let second = now + b", "let second = first");
  verify(alias, null, "bounded");
});

test("changing a deadline on stay leaves the old pending attempt with its own cutoff", async t => {
  const { verify, build } = project(t);
  const kept = split.replace("states v1", "event { Extend }\nstates v1")
    .replace("deadline: now + 10s", "deadline: first")
    .replace("state Active(s) {", "state Active(s) { on Extend => stay Active { deadline: now + 10s }");
  assert.deepEqual(verify(kept, null, "counterexample").report.projection.expiry.independent, ["API.fetch"]);
  const r = runtime(t, (await build()).splitMachine);
  r.at(1999, "Extend");
  assert.equal(r.state().value.deadline, 11999);
  r.at(2000);
  assert.equal((await r.pump()).intentsExpired, 1);
  assert.equal(r.state().tag, "Early");

  const unknown = kept.replace("event { Extend }", "event { Extend(Instant) }")
    .replace("on Extend => stay Active { deadline: now + 10s }", "on Extend(x) => stay Active { deadline: x }");
  const loose = verify(unknown.replace("invariant same_deadline: always (!in Early)", "witness either: in Late"), null, "bounded");
  assert.equal(loose.report.projection.cutoff, null);
  assert.ok(loose.report.inputCoverage.openGuards.some(g => g.source.includes("now < s.deadline")));
});

const refresh = `module Refresh
version 1
external API { send readonly fetch(timeout: Duration, safe_until: Instant) -> TimedOut | Expired }
event { Extend }
states v1 { Active { deadline: Instant } terminal Done }
machine Refresh uses API {
  init() => {
    let next = now + 10s
    send API.fetch(timeout: 1s, safe_until: next)
    enter Active { deadline: next }
  }
  state Active(s) {
    on Extend => if now >= s.deadline { enter Done } else {
      let next = now + 10s
      send API.fetch(timeout: 1s, safe_until: next)
      enter Active { deadline: next }
    }
    on API.fetch::TimedOut => if now >= s.deadline { enter Done } else {
      send API.fetch(timeout: 1s, safe_until: s.deadline)
      stay Active(s)
    }
    on API.fetch::Expired => enter Done
  }
}
contract { liveness forever: always (in Active ~> in Done) }`;

test("preserving one deadline forces progress, starting new windows can postpone it", async t => {
  const { verify, build } = project(t);
  const { report } = verify(refresh, null, "counterexample");
  assert.ok(report.projection.expiry.renewable);
  assert.equal(report.claims[0].status, "violated");
  assert.ok(report.trace.some(s => s.event === "Extend"));
  const r = runtime(t, (await build()).refreshMachine);
  for (let n = 1; n <= 100; n++) {
    r.at(1000 + n * 9000, "Extend");
    assert.equal((await r.pump()).intentsExpired, 0);
  }
  assert.equal(r.calls(), 100);
  assert.equal(r.state().value.deadline, 911000);
  r.at(911000);
  assert.equal((await r.pump()).intentsExpired, 1);
  assert.equal(r.state().tag, "Done");
  const fixed = refresh.replace("else {\n      let next = now + 10s", "else {\n      let next = s.deadline");
  const control = verify(fixed, null, "bounded").report;
  assert.equal(control.projection.expiry.renewable, false);
  assert.equal(control.inputCoverage.progressChecks, 1);
});
