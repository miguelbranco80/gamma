// A response can be lost for both the original payment and its lookup.
// Restart before dispatching the second *or third* saved payment.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const read = file => readFileSync(new URL("./exp2-payout/" + file, import.meta.url), "utf8");
const src = read("payout.gamma"), policy = read("payout.policy");
const first = "let safe_until = now + 6d";
const retry = "safe_until: p.safe_until)";
const store = "enter Paying(p with { attempts: p.attempts + 1 })";
const refresh = "enter Paying(p with { attempts: p.attempts + 1, safe_until: now + 6d })";
const variants = {
  good: src,
  wide: src.replace(first, "let safe_until = now + 8d"),
  newRequest: src.replace(retry, "safe_until: now + 6d)"),
  newSaved: src.replace(store, refresh),
  both: src.replace(retry, "safe_until: now + 6d)").replace(store, refresh),
  intermediate: src.replace("enter Reconciling(p)", "enter Reconciling(p with { safe_until: now + 6d })"),
  alias: src.replace(first,"let offset = 144h let safe_until = now + offset")
    .replace("send Bank.bank_payout(p.token", "let d = p.safe_until send Bank.bank_payout(p.token")
    .replace(retry, "safe_until: d)"),
};

const day = 86_400_000, start = 1_000_123;
async function restarted(machine, dbPath, pauseAt, resumeAge = 7 * day + 1) {
  let now = start;
  const commits = [], delivered = [];
  const open = bootId => new SqliteGammaStore({ dbPath, bootId, nowMs: () => now });
  const run = store => createRunner(machine, store, {
    execEmit() {},
    async execSend({ kind, payload, safeUntilMs }) {
      if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
      if (kind === "Bank.bank_lookup") return { tag: "TimedOut" };
      assert.equal(kind, "Bank.bank_payout");
      assert.equal(payload.key, "payout:order");
      assert.equal(payload.amount, 100);
      assert(now < safeUntilMs);
      delivered.push([now - start, safeUntilMs - start]);
      // Each accepted key is remembered for seven days after its first debit.
      if (!commits.length || now - commits.at(-1) >= 7 * day) commits.push(now);
      return now - start >= resumeAge ? { tag: "Paid", value: "receipt" } : { tag: "TimedOut" };
    },
  });
  const original = open("one");
  let queued;
  try {
    const worker = run(original);
    worker.create("p", { req: "order", amount: 100 });
    worker.dispatch("p", { kind: "Approve", payload: { who: "bob", sig: "sig:order:bob", epoch: 1 } });
    await worker.pumpUntilQuiescent("p");
    assert.equal(worker.getState("p").state.tag, "RetryWait");
    now += 5 * day;
    if (pauseAt === 3) {
      await worker.pumpUntilQuiescent("p");
      now += 5000;
    }
    const [timer] = original.findDueTimers("p", now);
    assert.equal(timer.name, "RetryNow");
    assert(worker.dispatch("p", { kind: timer.name, timerId: timer.timerId, payload: { at: timer.dueAtMs } }).accepted);
    const row = original.db.prepare("SELECT safe_until_ms FROM outbox WHERE kind = 'Bank.bank_payout' AND status = 'Pending'").get();
    queued = row.safe_until_ms - start;
    assert.equal(delivered.length, pauseAt - 1);
  } finally { original.close(); }

  now = start + resumeAge;
  const restored = open("two");
  try {
    const worker = run(restored);
    const stats = await worker.pumpUntilQuiescent("p");
    return { queued, delivered, commits: commits.length, expired: stats.intentsExpired, final: worker.getState("p").state.tag };
  } finally { restored.close(); }
}

test("the same payment key and the same request bound can still give two debits", async t => {
  const { verify, build, dir } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("approval.gamma"));
  assert.equal(new Set(Object.values(variants)).size, 7);
  for (const [name, app] of Object.entries(variants)) {
    const { report, out } = verify(app, policy, "bounded");
    assert.ok(report.claims.some(c => c.name === "Inv_payment_limit"));
    assert.ok(report.witnesses.some(w => w.name === "Reach_fifth_payment_request" && w.status === "reached"));
    const expected = ["good", "alias"].includes(name) ? "bounded" : "unverified";
    const { report: fixed, out: dir2 } = verify(app, policy, expected, "--fixed-window", "Bank.bank_payout=6d");
    assert.deepEqual(fixed.inputCoverage, report.inputCoverage);
    assert.equal(readFileSync(join(out, "PayoutFlow.tla"), "utf8"), readFileSync(join(dir2, "PayoutFlow.tla"), "utf8"));
    assert.equal(fixed.requestWindows.length, 1);
    const [w] = fixed.requestWindows;
    assert.equal(w.status, expected);
    assert.equal(w.operation, "Bank.bank_payout");
    assert.equal(w.durationMs, 6 * day);
    assert.match(fixed.replay, /--fixed-window Bank\.bank_payout=518400000ms/);
    if (w.status === "bounded") {
      for (const lines of [w.firstLines, w.retryLines]) {
        assert.equal(lines.length, 1);
        assert.match(app.split("\n")[lines[0] - 1], /send Bank\.bank_payout/);
      }
    } else {
      assert.deepEqual(fixed.diagnostics.map(d => d.code), ["E0822"]);
      assert.match(fixed.diagnostics[0].source, /send Bank\.bank_payout/);
      assert.match(fixed.diagnostics[0].message, name === "wide" ? /first Bank/ : /retry of Bank/);
    }
    const { payoutFlowMachine: machine } = await build();
    for (const n of [2, 3]) {
      const result = await restarted(machine, join(dir, name + n + ".db"), n);
      const lost = ["wide", "newRequest", "both"].includes(name) ||
        (n === 3 && ["newSaved", "intermediate"].includes(name));
      const why = name + " paused before dispatch " + n;
      assert.equal(result.queued > 7 * day, lost, why);
      assert.equal(result.delivered.length, lost ? n : n - 1, why);
      assert.equal(result.expired, lost ? 0 : 1, why);
      assert.equal(result.commits, lost ? 2 : 1, why);
      assert.equal(result.final, lost ? "Paid" : "NeedsReconciliation", why);
      if (!lost) {
        assert.equal(result.queued, 6 * day, why);
        assert(result.delivered.every(([, cutoff]) => cutoff === 6 * day), why);
      }
    }
    if (name === "good") {
      for (const delta of [-1, 0, 1]) {
        const r = await restarted(machine, join(dir, "boundary" + delta + ".db"), 2, 6 * day + delta);
        assert.equal(r.expired, Number(delta >= 0));
        assert.equal(r.commits, 1);
        assert.equal(r.delivered.length, delta < 0 ? 2 : 1);
        assert.equal(r.final, delta < 0 ? "Paid" : "NeedsReconciliation");
      }
    }
  }
});

const monitor = `module Sensor
version 1
external API { send readonly poll(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired }
event { Retry Refresh }
states v1 { Open { cutoff: Instant } Backoff { stamp: Instant, backup: Instant } terminal Done }
machine Sensor uses API {
  init() => {
    let start = now + 10s
    send API.poll(timeout: 1s, safe_until: start)
    enter Open { cutoff: start }
  }
  state Open(s) {
    ignore Retry, Refresh
    on API.poll::TimedOut => enter Backoff { stamp: s.cutoff, backup: s.cutoff }
    on API.poll::Ok | API.poll::Expired => enter Done
  }
  state Backoff(w) {
    on Refresh => stay Backoff { stamp: now + 10s, backup: w.backup }
    on Retry => {
      send API.poll(timeout: 1s, safe_until: w.backup)
      enter Open { cutoff: w.backup }
    }
  }
}`;

test("a loop can lose one copy of the deadline and keep another without changing the control state", t => {
  const { verify } = project(t);
  const options = ["--fixed-window", "API.poll=10s"];
  const pass = verify(monitor, null, "bounded", ...options);
  const rule = pass.report.requestWindows[0];
  assert.equal(rule.durationMs, 10_000);
  assert.equal(rule.firstLines.length, 1);
  assert.equal(rule.retryLines.length, 1);
  // The failure is reachable only after a trip around an abstract self-loop.
  const broken = monitor.replace("safe_until: w.backup", "safe_until: w.stamp");
  const lost = verify(broken, null, "unverified", ...options);
  assert.match(lost.report.diagnostics[0].message, /retry of API.poll.*stamp/);
  const shortened = verify(monitor, null, "unverified", "--fixed-window", "API.poll=11s");
  assert.match(shortened.report.diagnostics[0].message, /first API.poll/);
  const absent = verify(monitor, null, "unverified", "--fixed-window", "API.other=10s");
  assert.match(absent.report.diagnostics[0].message, /no reachable issue/);
  const noDate = monitor.replace(", safe_until: Instant", "").replace(" | Expired", "")
    .replace(" | API.poll::Expired", "").replace(", safe_until: start", "")
    .replace(", safe_until: w.backup", "");
  assert.match(verify(noDate, null, "unverified", ...options).report.diagnostics[0].message, /needs a safe_until/);
});

test("the same control node before and after a request cannot restart the window", t => {
  const { verify } = project(t);
  const loop = `module Cycle
version 1
external API { send readonly poll(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired }
event { Start }
states v1 { Idle Busy terminal Done }
machine Cycle uses API {
  init() => enter Idle
  state Idle { on Start => { send API.poll(timeout: 2s, safe_until: now + 10s) enter Busy } }
  state Busy {
    ignore Start
    on API.poll::TimedOut => enter Idle
    on API.poll::Ok | API.poll::Expired => enter Done
  }
}`;
  const check = app => verify(app, null, "unverified", "--fixed-window", "API.poll=10s").report;
  const report = check(loop);
  assert.match(report.diagnostics[0].message, /starts a new window/);
  assert.equal(report.requestWindows[0].firstLines.length, 1);
  const one = loop.replace("TimedOut => enter Idle", "TimedOut => enter Done");
  const result = verify(one, null, "bounded", "--fixed-window", "API.poll=10000ms");
  assert.deepEqual(result.report.requestWindows[0].retryLines, []);
  const unknown = one.replace("machine Cycle uses", "machine Cycle(d: Duration) uses").replace("now + 10s", "now + d");
  assert.match(check(unknown).diagnostics[0].message, /could not establish/);
});

test("parallel calls can have different windows in the same transition", t => {
  const { verify } = project(t);
  const app = `module Routes
version 1
external API {
  send readonly poll(timeout: Duration, safe_until: Instant) -> TimedOut | Expired
  send readonly read(timeout: Duration, safe_until: Instant) -> TimedOut | Expired
}
states v1 { Open terminal Done }
machine Routes uses API {
  init() => {
    send API.poll(timeout: 1s, safe_until: now + 10s)
    send API.read(timeout: 1s, safe_until: now + 20s)
    enter Open
  }
  state Open {
    on API.poll::{TimedOut | Expired} => enter Done
    on API.read::{TimedOut | Expired} => enter Done
  }
}`;
  const options = ["--fixed-window", "API.poll=10s", "--fixed-window", "API.read=20s"];
  const good = verify(app, null, "bounded", ...options).report;
  assert.deepEqual(good.requestWindows.map(w => w.durationMs), [10000, 20000]);
  const bad = verify(app.replace("now + 20s", "now + 10s"), null, "unverified", ...options).report;
  assert.deepEqual(bad.requestWindows.map(w => w.status), ["bounded", "unverified"]);
  assert.match(bad.diagnostics[0].message, /first API.read needs safe_until = now \+ 20s, found now \+ 10s/);
});
