// Count issued operations independently of pending names, delivery and
// application counters. Every model comes from the public CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");
function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "app.gamma");
  let n = 0;
  function run(...args) {
    const p = spawnSync(gamma, args, { encoding: "utf8", timeout: 60000 });
    assert.ifError(p.error);
    return p;
  }
  function verify(program, policy, expected) {
    writeFileSync(input, program);
    const owner = join(dir, "owner.policy");
    writeFileSync(owner, policy);
    const out = join(dir, "check-" + ++n);
    const p = run("verify", input, "--policy", owner, "--json", "--out", out);
    assert.match(p.stdout, /^\{/, p.stderr);
    const report = JSON.parse(p.stdout);
    assert.equal(report.status, expected, JSON.stringify(report.diagnostics));
    assert.equal(p.status, expected === "bounded" ? 0 : 1);
    return { report, out };
  }
  async function build() {
    const binding = join(dir, "model-" + n + ".ts");
    const p = run("build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime"));
    assert.equal(p.status, 0, p.stderr);
    return import(pathToFileURL(binding).href);
  }
  return { verify, build, dir };
}

const read = `module Read
version 1
external API {
  send readonly fetch(timeout: Duration) -> Found | TimedOut
  send readonly log(timeout: Duration) -> TimedOut
}
event { Cancel }
states v1 { Open terminal Done }
machine Read uses API {
  init() => { send API.fetch(timeout: 1s) enter Open }
  state Open {
    on Cancel => enter Done
    on API.fetch::Found => enter Done
    on API.fetch::TimedOut => { send API.fetch(timeout: 1s) stay Open }
  }
}`;

test("initial issue, replacement on stay and cancellation are counted across all replies", async t => {
  const { verify, build } = project(t);
  const rule = `contract {
    invariant minimum: always (sent(API.fetch) >= 1 && sent(API.log) == 0)
    invariant cancelled: always (seen(Cancel) ==> !pending(API.fetch))
    witness third: sent(API.fetch) > 2 && sent(API.fetch) < 4 && sent(API.fetch) != 2
    witness finished: sent(API.fetch) == 3 && seen(Cancel)
  }`;
  const { report, out } = verify(read, rule, "bounded");
  assert.deepEqual(report.witnesses[0].trace.map(s => s.event),
    ["init", "API.fetch::TimedOut", "API.fetch::TimedOut"]);
  assert.equal(report.witnesses[1].trace.at(-1).event, "Cancel");
  assert.deepEqual(report.projection.sent, { "API.fetch": { saturatesAt: 5 }, "API.log": { saturatesAt: 1 } });
  assert.deepEqual(report.witnesses[0].trace.map(s => s.sent["API.fetch"]), [1, 2, 3]);
  assert.deepEqual(report.witnesses[1].trace.at(-1).sent, { "API.fetch": 3, "API.log": 0 });
  // Largest threshold 4. Values above it merge even on an infinite run.
  const dot = readFileSync(join(out, "Control.dot"), "utf8");
  assert.match(dot, /sent_3_API_fetch = 5/);
  assert.doesNotMatch(dot, /sent_3_API_fetch = 6/);

  const max = "contract { invariant limit: always (sent(API.fetch) <= 3) }";
  const failure = verify(read, max, "counterexample").report;
  assert.equal(failure.claims.find(c => c.status === "violated").name, "Inv_limit");
  assert.deepEqual(failure.trace.map(s => s.event),
    ["init", "API.fetch::TimedOut", "API.fetch::TimedOut", "API.fetch::TimedOut"]);
  assert.deepEqual(failure.trace.at(-1).sent["API.fetch"], { atLeast: 4 });
  const { readMachine: m } = await build();
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "count", nowMs: () => 10 });
  t.after(() => store.close());
  store.createInstance(m, "test", {});
  for (const step of failure.trace.slice(1)) {
    const [job] = store.claimPendingOutbox("test", 10);
    const result = store.dispatchEvent(m, "test", { kind: step.event, attemptId: job.attemptId, claimGen: job.claimGen });
    assert.equal(result.accepted, true);
  }
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind = 'API.fetch'").get().n, 4);
  assert.equal(store.claimPendingOutbox("test", 10).length, 1);
  verify(read.replace("send API.fetch(timeout: 1s) stay Open", "enter Done"), max, "bounded");
});

test("send observers reject unknown operations, unrepresentable bounds and non-literals", t => {
  const { verify } = project(t);
  for (const [formula, code] of [
    ["sent(API.typo) <= 2", "E0704"],
    ["sent(API.fetch) == 2147483647", "E0709"],
    ["sent(API.fetch) < 2s", "E0708"],
    ["sent(API.fetch)", "E0708"],
  ]) {
    const result = verify(read, "contract { invariant limit: always (" + formula + ") }", "invalid");
    assert.equal(result.report.diagnostics[0].code, code);
    assert.match(result.report.diagnostics[0].file, /owner\.policy$/);
  }
});

const payout = new URL("./exp2-payout/", import.meta.url);
const load = file => readFileSync(new URL(file, payout), "utf8");

async function attempts(m) {
  let now = 1_000_000;
  const s = new SqliteGammaStore({ dbPath: ":memory:", bootId: "tries", nowMs: () => now });
  const calls = [];
  try {
    const runner = createRunner(m, s, {
      execEmit() {},
      async execSend({ kind, payload }) {
        if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
        if (kind === "Bank.bank_lookup") return { tag: "NotFound" };
        assert.equal(kind, "Bank.bank_payout");
        calls.push(payload.key);
        return { tag: "TimedOut" };
      },
    });
    runner.create("p", { req: "p", amount: 100 });
    runner.dispatch("p", { kind: "Approve", payload: { who: "bob", sig: "sig:p:bob", epoch: 1 } });
    // Supply exactly six chances to pay. The reset case remains open.
    for (let n = 0; n < 6; n++) {
      await runner.pumpUntilQuiescent("p");
      now += 5000;
    }
    const { n } = s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind = 'Bank.bank_payout'").get();
    assert.deepEqual(calls, Array(n).fill("payout:p"));
    return [n, runner.getState("p").state.tag];
  } finally { s.close(); }
}

test("two, five and six payment requests must differ in the model and SQLite", async t => {
  const { verify, build, dir } = project(t);
  const app = load("payout.gamma");
  writeFileSync(join(dir, "approval.gamma"), load("approval.gamma"));
  const policy = `contract {
  invariant payment_limit: always (sent(Bank.bank_payout) <= 5)
  witness fifth_payment_request: sent(Bank.bank_payout) == 5
}`;
  const guard = "p.attempts >= 5", update = "p.attempts + 1";
  const variants = [
    [app, "bounded", 5],
    [app.replace(guard, "5 <= p.attempts"), "bounded", 5],
    [app.replace("if " + guard + " {", "if !(p.attempts < 5) {")
      .replace("enter Paying(p with { attempts: " + update + " })",
        "let prior = p let increased = 1 + prior.attempts let again = prior with { attempts: increased } enter Paying(again)"),
      "bounded", 5],
    [app.replace(guard, "p.attempts >= 2"), "unverified", 2],
    [app.replace(update, "p.attempts + 2"), "unverified", 3],
    [app.replace(guard, "p.attempts > 5"), "counterexample", 6],
    [app.replace(update, "1"), "counterexample", 6, "RetryWait"],
  ];
  assert.equal(new Set(variants.map(([code]) => code)).size, variants.length);
  for (const [code, expected, count, tag = "NeedsReconciliation"] of variants) {
    const { report } = verify(code, policy, expected);
    const { payoutFlowMachine } = await build();
    assert.deepEqual(await attempts(payoutFlowMachine), [count, tag]);
    if (expected === "bounded") {
      assert.equal(report.witnesses[0].trace.filter(s => s.event === "RetryNow").length, 4);
      assert.deepEqual(report.witnesses[0].trace.at(-1).sent, { "Bank.bank_payout": 5 });
      assert.deepEqual(report.witnesses[0].trace.at(-1).savedNumbers, { attempts: 5 });
      assert.equal(report.witnesses[0].trace[0].savedNumbers.attempts, null);
      assert.deepEqual(report.projection.savedNumbers, { attempts: { saturatesAt: 6 } });
      assert.deepEqual(report.projection.cutoff, { field: "safe_until", states: ["Paying", "Reconciling", "RetryWait"] });
      assert.deepEqual(report.projection.timerDeclarations.map(d => [d.event, d.afterMs]),
        [["CheckTimedOut", 30_000], ["ApprovalExpired", 86_400_000], ["RetryNow", 5000]]);
      assert.deepEqual(report.inputCoverage.openGuards.map(g => g.source),
        ["match Approval.verify(req, a.who, a.sig, a.epoch) {"]);
    } else if (expected === "counterexample") {
      assert.equal(report.claims.find(c => c.status === "violated").name, "Inv_payment_limit");
      assert.equal(report.trace.filter(s => s.event === "RetryNow").length, 5);
      assert.deepEqual(report.trace.at(-1).sent, { "Bank.bank_payout": { atLeast: 6 } });
      assert.deepEqual(report.trace.at(-1).savedNumbers.attempts, tag === "RetryWait" ? 1 : { atLeast: 6 });
    } else {
      assert.equal(report.diagnostics[0].code, "E0814");
      assert.equal(report.witnesses[0].status, "unreachable");
    }
  }
});

test("all six comparisons agree with a distinct send counter before and after saturation", t => {
  const { verify } = project(t);
  const ops = ["==", "!=", "<", "<=", ">", ">="];
  const events = ops.map((_, i) => "Test" + i);
  const guards = ops.map((op, i) => `on ${events[i]} => if saved.page ${op} 2 { enter Yes } else { enter No }`);
  // The first page is numbered zero and was requested on initialization.
  // The independent send count is therefore one higher.
  const rules = ops.map((op, i) => `
    invariant yes${i}: always ((seen(${events[i]}) && in Yes) ==> sent(API.fetch) ${op} 3)
    invariant no${i}: always ((seen(${events[i]}) && in No) ==> !(sent(API.fetch) ${op} 3))`);
  const program = `module Pages
version 1
external API { send readonly fetch(timeout: Duration) -> TimedOut }
event { ${events.join(" ")} }
states v1 { Open { page: Nat } terminal Yes terminal No }
machine Pages uses API {
  init() => { send API.fetch(timeout: 1s) enter Open { page: 0 } }
  state Open(saved) {
    on API.fetch::TimedOut => { send API.fetch(timeout: 1s) stay Open { page: saved.page + 1 } }
    ${guards.join("\n    ")}
  }
}
contract { ${rules.join("\n")} }`;
  const policy = "contract { witness late: sent(API.fetch) >= 9 && seen(Test0) }";
  const { report, out } = verify(program, policy, "bounded");
  assert.equal(report.claims.length, 12);
  assert.equal(report.witnesses[0].trace.at(-1).state, "No");
  const dot = readFileSync(join(out, "Control.dot"), "utf8");
  assert.match(dot, /num_page = 3/);
  assert.match(dot, /sent_3_API_fetch = 10/);
  const off = verify(program.replace("saved.page == 2", "saved.page == 3"), policy, "counterexample");
  assert.ok(off.report.claims.some(c => c.status === "violated" && /^Inv_(yes|no)0$/.test(c.name)));
});

test("an unmodeled assignment neither keeps stale precision nor selects a branch by accident", t => {
  const { verify } = project(t);
  const program = `module Gate
version 1
event { Set(Nat) Check }
states v1 { First Testing { n: Nat } terminal Yes terminal No }
machine Gate {
  init() => enter First
  state First {
    on Set(x) => enter Testing { n: x }
    ignore Check
  }
  state Testing(s) {
    ignore Set
    on Check => if s.n < 3 { enter Yes } else { enter No }
  }
}
contract { witness low: in Yes witness high: in No }`;
  const policy = "contract { invariant checked: always (is_terminal ==> seen(Check)) }";
  const run = verify(program, policy, "bounded");
  assert.deepEqual(run.report.witnesses.map(w => w.status), ["reached", "reached"]);
  assert.deepEqual(run.report.inputCoverage.openGuards.map(g => g.source), [
    "on Check => if s.n < 3 { enter Yes } else { enter No }",
  ]);
  for (const [value, lost] of [["2", "Reach_high"], ["3", "Reach_low"], ["9007199254740991", "Reach_low"]]) {
    const exact = verify(program.replace("n: x", "n: " + value), policy, "unverified");
    assert.equal(exact.report.witnesses.find(w => w.status !== "reached").name, lost);
    assert.deepEqual(exact.report.inputCoverage.openGuards, []);
  }
});
