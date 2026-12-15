// Experiment 2 Single-Source TLA+ / TLC Verification + Runtime Trace Validation (B_impl <= B_spec):
//   1. Clean `payout.gamma` passes TLC (0 deadlocks, TypeOK, 5 safety invariants, 4 temporal liveness properties).
//   2. 4 TLC mutant groups (PT1–PT4) pass `gamma check` statically, then are CAUGHT by TLC from the same `.gamma` AST:
//        - PT1: Deadline polarity and removal -> `NoLateRetry`. Repeated lookup -> `Live_settling_eventually_finishes`.
//        - PT2: Approval bypass (`Checking` jumps directly to `Paid` after second `Pass`) -> `Inv_paid_requires_approval` fails
//        - PT3: `Draining` livelock (re-sends cancel and stays in `Draining` on `Drained`) -> `Live_draining_eventually_finishes` fails
//        - PT4: Re-entry loses the pending sibling. A redundant send outlives its handle.
//   3. Runtime Trace Validation (`B_impl <= B_spec`): 6 REAL SQLite runs replayed step-by-step against `PayoutFlow.tla`
//      in TLC, verifying `state`, `lin_budget`, `lin_compliance`, `outbox` (set), and `slot_target` at every transition.
//   4. Real `SqliteGammaStore` adapter mutant dropping outbox insert on `Budget::Fail` -> REJECTED by TLC (`Deadlock reached`).

import assert from "node:assert/strict";
import { modelCheck, pastCutoff } from "../../tlc.ts";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTlc, tlcSummary } from "@gamma/cli/tlc.mjs";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";

import {
  createRunner,
  SqliteGammaStore,
  type OutboxClaim,
  type SendReply,
  type TraceStep,
} from "@gamma/runtime";
import { payoutFlowMachine } from "../src/generated/payout-flow.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const GAMMA_BIN = path.join(REPO_ROOT, "node_modules/.bin/gamma");
const APPROVAL_SRC = path.join(ROOT, "approval.gamma");
const PAYOUT_SRC = path.join(ROOT, "payout.gamma");
const TLA_DIR = path.join(ROOT, "src/generated/tla");
const TLC_JAR = process.env.TLC_JAR ?? path.join(REPO_ROOT, "tools/tla2tools.jar");
const DAY_MS = 86_400_000;

function compileAndRunTlc(payoutSource: string): {
  checkStatus: number;
  checkOutput: string;
  tlcStatus: number;
  tlcOutput: string;
  model: string;
} {
  assert.ok(fs.existsSync(TLC_JAR), `tla2tools.jar not found at ${TLC_JAR} (set TLC_JAR env var)`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-exp2-tlc-"));
  fs.copyFileSync(APPROVAL_SRC, path.join(workDir, "approval.gamma"));
  const srcFile = path.join(workDir, "payout.gamma");
  const tlaDir = path.join(workDir, "tla");
  fs.writeFileSync(srcFile, payoutSource, "utf8");

  try {
    const chk = spawnSync(GAMMA_BIN, ["check", srcFile], { encoding: "utf8" });
    const checkOutput = `${chk.stdout}${chk.stderr}`;
    if ((chk.status ?? 1) !== 0) {
      return { checkStatus: chk.status ?? 1, checkOutput, tlcStatus: -1, tlcOutput: "", model: "" };
    }

    const gen = spawnSync(GAMMA_BIN, ["tla", srcFile, tlaDir], { encoding: "utf8" });
    assert.equal(gen.status, 0, `gamma tla failed:\n${gen.stderr}`);

    // Independent transition policy. Keep the generated contract and every
    // original invariant/liveness check enabled in the extended model.
    const model = fs.readFileSync(path.join(tlaDir, "PayoutFlow.tla"), "utf8");
    const cfg = path.join(tlaDir, "PayoutFlow.cfg");
    fs.writeFileSync(path.join(tlaDir, "PayoutPolicy.tla"), String.raw`---- MODULE PayoutPolicy ----
EXTENDS PayoutFlow

NoLateRetry == [][past_safe_until =>
  ~((state = "Reconciling" /\ state' = "RetryWait") \/
    (state = "RetryWait" /\ state' = "Paying"))]_vars
====
`);
    fs.appendFileSync(cfg, "\nPROPERTY NoLateRetry\n");

    return {
      checkStatus: 0,
      checkOutput,
      model,
      ...modelCheck(TLC_JAR, path.join(tlaDir, "PayoutPolicy.tla"), cfg),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

interface PayoutTlaTraceEntry {
  readonly ev: string;
  readonly replay: boolean;
  readonly state: string;
  readonly linBudget: boolean;
  readonly linCompliance: boolean;
  readonly outbox: readonly string[];
  readonly slotTarget: string;
}

function extractLinearFlags(val: unknown): { linBudget: boolean; linCompliance: boolean } {
  const obj = val as { budget?: { tag?: string }; compliance?: { tag?: string } } | undefined;
  return {
    linBudget: obj?.budget?.tag === "Some",
    linCompliance: obj?.compliance?.tag === "Some",
  };
}

function normalizePayoutTrace(raw: readonly TraceStep[]): PayoutTlaTraceEntry[] {
  const out: PayoutTlaTraceEntry[] = [];
  let crossedSafe = false;

  for (let i = 0; i < raw.length; i++) {
    const s = raw[i]!;
    const outbox = s.activeOutboxKinds ?? (s.activeOutboxKind === "NONE" ? [] : [s.activeOutboxKind]);
    const { linBudget, linCompliance } = extractLinearFlags(s.stateValue);

    if (i === 0) {
      out.push({
        ev: "Init",
        replay: false,
        state: s.stateTag,
        linBudget,
        linCompliance,
        outbox,
        slotTarget: s.slotTarget,
      });
      continue;
    }

    const needsClockAdvance = !crossedSafe && pastCutoff(raw[i - 1]!, s, "safeUntil");
    if (needsClockAdvance) {
      const prev = out[out.length - 1]!;
      out.push({
        ev: "__clock_past_safe",
        replay: false,
        state: prev.state,
        linBudget: prev.linBudget,
        linCompliance: prev.linCompliance,
        outbox: prev.outbox,
        slotTarget: prev.slotTarget,
      });
      crossedSafe = true;
    }

    out.push({
      ev: s.eventKind,
      replay: s.phase === "Replay",
      state: s.stateTag,
      linBudget,
      linCompliance,
      outbox,
      slotTarget: s.slotTarget,
    });
  }
  return out;
}

function validatePayoutTraceInTlc(label: string, rawTrace: readonly TraceStep[], modelDir = TLA_DIR): { ok: boolean; output: string } {
  assert.ok(fs.existsSync(TLC_JAR), `tla2tools.jar not found at ${TLC_JAR}`);
  const entries = normalizePayoutTrace(rawTrace);
  assert.ok(entries.length >= 2, `trace ${label} must have at least 2 states`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-exp2-trace-"));
  fs.copyFileSync(path.join(modelDir, "PayoutFlow.tla"), path.join(workDir, "PayoutFlow.tla"));

  try {
    const tlaRecords = entries
      .map((e) => {
        const outboxSet = `{${e.outbox.map((k) => `"${k}"`).join(", ")}}`;
        return `  [ev |-> "${e.ev}", replay |-> ${e.replay ? "TRUE" : "FALSE"}, state |-> "${e.state}", lin_budget |-> ${e.linBudget ? "TRUE" : "FALSE"}, lin_compliance |-> ${e.linCompliance ? "TRUE" : "FALSE"}, outbox |-> ${outboxSet}, slot_target |-> "${e.slotTarget}"]`;
      })
      .join(",\n");

    const traceTla = `---- MODULE PayoutFlowTrace ----
EXTENDS PayoutFlow, Naturals, Sequences

VARIABLE idx

Trace == <<
${tlaRecords}
>>

TraceInit ==
  /\\ idx = 1
  /\\ Init
  /\\ state = Trace[1].state
  /\\ lin_budget = Trace[1].lin_budget
  /\\ lin_compliance = Trace[1].lin_compliance
  /\\ outbox = Trace[1].outbox
  /\\ slot_target = Trace[1].slot_target

TraceNext ==
  \\/ /\\ idx < Len(Trace)
     /\\ replay_pending = Trace[idx + 1].replay
     /\\ StepForEvent(Trace[idx + 1].ev)
     /\\ state' = Trace[idx + 1].state
     /\\ lin_budget' = Trace[idx + 1].lin_budget
     /\\ lin_compliance' = Trace[idx + 1].lin_compliance
     /\\ outbox' = Trace[idx + 1].outbox
     /\\ slot_target' = Trace[idx + 1].slot_target
     /\\ idx' = idx + 1
  \\/ /\\ idx = Len(Trace)
     /\\ ~replay_pending
     /\\ UNCHANGED <<vars, idx>>

TraceSpec == TraceInit /\\ [][TraceNext]_<<vars, idx>>
====
`;

    const traceCfg = `SPECIFICATION TraceSpec
CHECK_DEADLOCK TRUE
INVARIANT TypeOK
INVARIANT Inv_no_terminal_with_live_check
INVARIANT Inv_paid_requires_approval
INVARIANT Inv_checks_keep_requests
INVARIANT Inv_drains_keep_requests
INVARIANT Inv_requests_have_handles
`;

    fs.writeFileSync(path.join(workDir, "PayoutFlowTrace.tla"), traceTla, "utf8");
    fs.writeFileSync(path.join(workDir, "PayoutFlowTrace.cfg"), traceCfg, "utf8");

    const res = runTlc(
      [
        "-XX:+UseParallelGC",
        "-cp",
        TLC_JAR,
        "tlc2.TLC",
        "-workers",
        "1",
        "-cleanup",
        "-config",
        path.join(workDir, "PayoutFlowTrace.cfg"),
        path.join(workDir, "PayoutFlowTrace.tla"),
      ],
      { encoding: "utf8", cwd: workDir },
    );

    const output = `${res.stdout}${res.stderr}`;
    return { ok: tlcSummary(output, res.status).success, output };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

describe("Experiment 2: Single-source TLA+ / TLC verification + SQLite trace validation", () => {
  const origGamma = fs.readFileSync(PAYOUT_SRC, "utf8");

  it("clean payout.gamma passes TLC: 0 deadlocks, TypeOK, 5 safety invariants, and 4 temporal liveness properties", () => {
    const res = compileAndRunTlc(origGamma);
    assert.equal(res.checkStatus, 0, res.checkOutput);
    assert.equal(res.tlcStatus, 0, `Expected TLC to pass cleanly, got:\n${res.tlcOutput}`);
    assert.match(res.tlcOutput, /Model checking completed\. No error has been found\./);
  });

  it("a helper preserves rejection through SQLite reopen, cancellation and TLC replay", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-refactor-"));
    const src = path.join(work, "payout.gamma");
    const generated = path.join(work, "payout.ts");
    const dbPath = path.join(work, "payout.sqlite");
    const trace: TraceStep[] = [];
    const source = origGamma
      .replace("external Host {", `fn destination(d: DrainTarget) -> DrainTarget { d }
fn after_failure(why: String) -> DrainTarget {
  let result = ToRejected(why)
  destination(result)
}

external Host {`)
      .replaceAll("target: ToRejected(why)", "target: after_failure(why)");
    assert.match(source, /target: after_failure/);
    try {
      fs.writeFileSync(src, source);
      fs.copyFileSync(APPROVAL_SRC, path.join(work, "approval.gamma"));
      fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(work, "node_modules"));
      fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ type: "module" }));
      for (const args of [["build", src, generated], ["tla", src, work]]) {
        const proc = spawnSync(GAMMA_BIN, args, { encoding: "utf8" });
        assert.equal(proc.status, 0, proc.stderr);
      }
      assert.equal(fs.readFileSync(path.join(work, "PayoutFlow.tla"), "utf8"),
        fs.readFileSync(path.join(TLA_DIR, "PayoutFlow.tla"), "utf8"));
      const typecheck = spawnSync(path.join(REPO_ROOT, "node_modules/.bin/tsc"),
        ["--strict", "--noEmit", "--target", "ES2023", "--module", "NodeNext",
         "--types", "node", "--allowImportingTsExtensions", "--skipLibCheck", generated],
        { encoding: "utf8", cwd: work });
      assert.equal(typecheck.status, 0, typecheck.stdout + typecheck.stderr);
      const { payoutFlowMachine: machine }: typeof import("../src/generated/payout-flow.ts") =
        await import(pathToFileURL(generated).href);
      const open = (bootId: string) => {
        const store = new SqliteGammaStore({ dbPath, bootId, nowMs: () => 100, onTrace: step => trace.push(step) });
        const runner = createRunner(machine, store, {
          execEmit: () => {},
          execSend: async () => { throw new Error("manual delivery only"); },
        });
        return { store, runner };
      };
      const a = open("before");
      try {
        a.runner.create("job", { req: "order", amount: 307 });
        const budget = a.store.claimPendingOutbox("job", 100).find(c => c.kind === "Checks.run_budget")!;
        a.runner.dispatch("job", { kind: "Checks.run_budget::Fail", payload: "insufficient",
          attemptId: budget.attemptId, claimGen: budget.claimGen });
        assert.deepEqual(a.runner.getState("job")?.state, {
          tag: "Draining", value: { budget: { tag: "None" },
            compliance: { tag: "Some", value: { checkId: "order:compliance" } },
            target: { tag: "ToRejected", value: "insufficient" } },
        });
      } finally { a.store.close(); }
      const b = open("after");
      try {
        const outstanding = b.store.claimPendingOutbox("job", 100);
        assert.deepEqual(outstanding.map(c => [c.kind, c.payload]),
          [["Checks.cancel_compliance", { req: "order", checkId: "order:compliance" }]]);
        const cancel = outstanding[0]!;
        b.runner.dispatch("job", { kind: "Checks.cancel_compliance::Drained",
          attemptId: cancel.attemptId, claimGen: cancel.claimGen });
        assert.deepEqual(b.runner.getState("job")?.state, { tag: "Rejected", value: "insufficient" });
      } finally { b.store.close(); }
      const replay = validatePayoutTraceInTlc("extracted-helper", trace, work);
      assert(replay.ok, replay.output);
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  });

  it("drain helper, changed destination, dropped wait and unsupported return have distinct verdicts", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-drain-"));
    const source = fs.readFileSync(path.join(ROOT, "tests/fixtures/drain.gamma"), "utf8");
    const input = path.join(work, "drain.gamma");
    const generate = (text: string) => {
      fs.writeFileSync(input, text);
      return spawnSync(GAMMA_BIN, ["tla", input, work], { encoding: "utf8" });
    };
    const tlc = () => runTlc(["-XX:+UseParallelGC", "-cp", TLC_JAR,
      "tlc2.TLC", "-workers", "1", "-cleanup", "Drain"], { encoding: "utf8", cwd: work });
    try {
      const ref = generate(source);
      assert.equal(ref.status, 0, ref.stderr);
      const model = () => fs.readFileSync(path.join(work, "Drain.tla"), "utf8");
      const expected = model();
      assert.match(expected, /slot_target' = "ToRejected"/);
      const good = tlc();
      assert.ok(tlcSummary(good.stdout + good.stderr, good.status).success, good.stdout + good.stderr);
      const inline = generate(source.replace("target: after_failure(why)", "target: ToRejected(why)"));
      assert.equal(inline.status, 0, inline.stderr);
      assert.equal(model(), expected);
      const changed = generate(source.replace("ToRejected(why)", "ToCancelled"));
      assert.equal(changed.status, 0, changed.stderr);
      const broken = tlc();
      assert.notEqual(broken.status, 0);
      assert.match(broken.stdout, /Invariant Inv_failure_is_not_cancellation is violated/);
      const leak = generate(source.replace(/enter Draining \{[^\n]+/, "enter Rejected(why)"));
      assert.equal(leak.status, 1);
      assert.match(leak.stderr, /E0204/);
      const unknown = generate(source.replace("ToRejected(why)",
        'if why == "special" { ToCancelled } else { ToRejected(why) }'));
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /E0802.*line \d+.*Draining\.target/);
      const build = spawnSync(GAMMA_BIN, ["build", input, path.join(work, "drain.ts")]);
      assert.equal(build.status, 0, String(build.stderr));
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  });

  it("PT4: re-entry keeps a live sibling but loses its SQLite request in both phases and reply orders", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-sibling-"));
    const src = path.join(work, "payout.gamma");
    fs.copyFileSync(APPROVAL_SRC, path.join(work, "approval.gamma"));
    function counterexample(source: string, claim: string, event: string) {
      assert.notEqual(source, origGamma);
      fs.writeFileSync(src, source);
      const proc = spawnSync(GAMMA_BIN, ["verify", src, "--json", "--require", claim], { encoding: "utf8" });
      assert.equal(proc.status, 1, proc.stdout + proc.stderr);
      const report = JSON.parse(proc.stdout);
      assert.equal(report.status, "counterexample", JSON.stringify(report.diagnostics));
      assert.equal(report.diagnostics[0].message, "Invariant " + claim + " is violated.");
      const last = report.trace.at(-1);
      assert.equal(last.event, event);
      assert.equal(last.source, source.split("\n")[last.line - 1]!.trim());
      return last.source;
    }
    try {
      for (const draining of [false, true]) {
        const phase = draining ? "Draining" : "Checking";
        const op = draining ? "Checks.cancel_" : "Checks.run_";
        const reply = draining ? "::Drained" : "::Pass";
        const claim = draining ? "Inv_drains_keep_requests" : "Inv_checks_keep_requests";
        for (const first of ["budget", "compliance"]) {
          const sibling = first === "budget" ? "compliance" : "budget";
          const line = "Some(" + sibling[0] + "h) => stay " + phase + " {";
          const changed = origGamma.replace(line, line.replace("stay", "enter"));
          const event = op + first + reply;
          assert.match(counterexample(changed, claim, event), /=> enter /);
          const binding = path.join(work, phase + "-" + first + ".ts");
          const built = spawnSync(GAMMA_BIN, ["build", src, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
            { encoding: "utf8" });
          assert.equal(built.status, 0, built.stderr);
          const mutant: typeof import("../src/generated/payout-flow.ts") = await import(pathToFileURL(binding).href);
          for (const machine of [payoutFlowMachine, mutant.payoutFlowMachine]) {
            const original = machine === payoutFlowMachine;
            let now = 100;
            const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "probe", nowMs: () => now });
            try {
              store.createInstance(machine, "a", { req: "a", amount: 500 });
              if (draining) store.dispatchEvent(machine, "a", { kind: "Cancel" });
              const claims = store.claimPendingOutbox("a", now);
              const early = claims.find(c => c.kind === op + first)!;
              const late = claims.find(c => c.kind === op + sibling)!;
              now += 5_000;
              const step = store.dispatchEvent(machine, "a", {
                kind: event, attemptId: early.attemptId, claimGen: early.claimGen,
              });
              assert.equal(step.accepted, true);
              assert.equal(step.state.tag, phase);
              assert.deepEqual(extractLinearFlags(step.state.value), {
                linBudget: sibling === "budget", linCompliance: sibling === "compliance",
              });
              const row = store.db.prepare("SELECT status FROM outbox WHERE attempt_id = ?").get(late.attemptId);
              assert.equal(row?.status, original ? "Dispatched" : "Cancelled");
              if (!draining) {
                const timer = store.db.prepare("SELECT due_at_ms FROM timers WHERE status = 'Active'").get();
                assert.equal(timer?.due_at_ms, original ? 30_100 : 35_100);
              }
              const second = store.dispatchEvent(machine, "a", {
                kind: op + sibling + reply, attemptId: late.attemptId, claimGen: late.claimGen,
              });
              assert.equal(second.accepted, original);
              assert.equal(second.state.tag, original ? (draining ? "Cancelled" : "WaitingApproval") : phase);
            } finally { store.close(); }
          }
        }
      }
      // A request for an already closed handle breaks only the converse implication.
      const keep = "stay Checking { budget: None, compliance: Some(ch) }";
      const extra = origGamma.replace(keep, "{ send Checks.run_budget(req, amount, timeout: 10s) " + keep + " }");
      counterexample(extra, "Inv_requests_have_handles", "Checks.run_budget::Pass");
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  });

  it("PT1: deadline aliases preserve the model, removed or reversed cutoffs fail the retry policy", () => {
    const guard = "if now >= p.safe_until {";
    // Extract the lookup guard (the old lowering lost timeout progress here).
    // Reverse operands and negate the timer guard without changing its meaning.
    const alias = origGamma
      .replace("on Bank.bank_lookup::{NotFound | TimedOut} =>\n      " + guard,
        "on Bank.bank_lookup::{NotFound | TimedOut} => {\n      let expired = now >= p.safe_until\n      if expired {")
      .replace("      }\n  }\n\n  state RetryWait", "      }\n    }\n  }\n\n  state RetryWait")
      .replace("on RetryNow =>\n      " + guard, "on RetryNow =>\n      if !(p.safe_until > now) {");
    assert.ok(alias.includes("let expired") && alias.includes("!(p.safe_until > now)"));
    const aliased = compileAndRunTlc(alias);
    assert.equal(aliased.checkStatus, 0, aliased.checkOutput);
    assert.equal(aliased.tlcStatus, 0, aliased.tlcOutput);
    assert.equal(aliased.model, fs.readFileSync(path.join(TLA_DIR, "PayoutFlow.tla"), "utf8"));

    const mutated = origGamma.replace(
      `    on Bank.bank_lookup::{NotFound | TimedOut} =>\n      if now >= p.safe_until {\n        emit Host.log("payout_past_safe_until", req)\n        enter NeedsReconciliation(p.key)\n      } else if p.attempts >= 5 {\n        emit Host.log("payout_max_attempts", req)\n        enter NeedsReconciliation(p.key)\n      } else {\n        emit Host.log("payout_retry_scheduled", req)\n        enter RetryWait(p)\n      }`,
      `    on Bank.bank_lookup::{NotFound | TimedOut} => {\n      emit Host.log("payout_retry_scheduled", req)\n      enter RetryWait(p)\n    }`,
    );
    assert.notEqual(mutated, origGamma, "PT1 mutation must change source");

    const reversed = "if now < p.safe_until {";
    for (const source of [
      mutated,
      origGamma.replace(guard, reversed),
      origGamma.replace("on RetryNow =>\n      " + guard, "on RetryNow =>\n      " + reversed),
    ]) {
      assert.notEqual(source, origGamma);
      const res = compileAndRunTlc(source);
      assert.equal(res.checkStatus, 0, res.checkOutput);
      assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject a post-cutoff retry");
      assert.match(res.tlcOutput, /Action property NoLateRetry is violated/, res.tlcOutput);
    }
    // Removing just the first guard can still terminate at the timer. Separately
    // exercise the existing liveness property with an actual lookup loop.
    const loop = mutated.replace(
      "enter RetryWait(p)",
      "send Bank.bank_lookup(p.key, timeout: 5s)\n      enter Reconciling(p)",
    );
    assert.notEqual(loop, mutated);
    const stuck = compileAndRunTlc(loop);
    assert.equal(stuck.checkStatus, 0, stuck.checkOutput);
    assert.notEqual(stuck.tlcStatus, 0);
    assert.match(stuck.tlcOutput, /Live_settling_eventually_finishes/, stuck.tlcOutput);
  });

  it("TLC Safety Mutant PT2 (approval bypass from Checking straight to Paid): PASSES gamma check, CAUGHT by TLC", () => {
    // Realistic business-logic bug: when both checks pass, close both linear handles validly then enter Paid("auto-bypass")
    // without ever receiving `Approve`. Linear types & type-checking are happy — TLC catches `Inv_paid_requires_approval`!
    const mutated = origGamma.replace(
      `            None     => enter WaitingApproval { notes: None }`,
      `            None     => enter Paid("auto-bypass")`,
    );
    assert.notEqual(mutated, origGamma, "PT2 mutation must change source");

    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, `Expected gamma check to pass PT2, got:\n${res.checkOutput}`);
    assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject unapproved Paid PT2!");
    assert.match(res.tlcOutput, /Invariant Inv_paid_requires_approval is violated/);
  });

  it("TLC Liveness Mutant PT3 (Draining livelock on cancel_compliance::Drained): PASSES gamma check, CAUGHT by TLC", () => {
    // Realistic bug: `cancel_compliance::Drained` accidentally re-sends `cancel_compliance` and stays in Draining
    // (preserving `Some(ch)` so linear checking passes!). TLC catches `Live_draining_eventually_finishes`!
    const mutated = origGamma.replace(
      `    on Checks.cancel_compliance::Drained =>\n      match d.compliance {\n        Some(ch) => {\n          close ch\n          match d.budget {\n            Some(bh) => stay Draining { budget: Some(bh), compliance: None, target: d.target }\n            None =>\n              match d.target {\n                ToCancelled => {\n                  emit Host.log("payout_cancelled", req)\n                  enter Cancelled\n                }\n                ToRejected(why) => {\n                  emit Host.log_reason("payout_rejected", why)\n                  enter Rejected(why)\n                }\n              }\n          }\n        }\n        None => stay Draining(d)\n      }`,
      `    on Checks.cancel_compliance::Drained =>\n      match d.compliance {\n        Some(ch) => {\n          send Checks.cancel_compliance(req, ch.check_id, timeout: 5s)\n          emit Host.log("bug_drain_loop", req)\n          stay Draining { budget: d.budget, compliance: Some(ch), target: d.target }\n        }\n        None => stay Draining(d)\n      }`,
    );
    assert.notEqual(mutated, origGamma, "PT3 mutation must change source");

    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, `Expected gamma check to pass PT3, got:\n${res.checkOutput}`);
    assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject Draining livelock PT3!");
    assert.match(res.tlcOutput, /Live_draining_eventually_finishes/);
  });

  it("Runtime trace validation (B_impl <= B_spec): 6 real SQLite PayoutFlow runs verified against PayoutFlow.tla", async () => {
    const scenarios: Array<{
      name: string;
      run: (ctx: {
        advance: (ms: number) => void;
        store: SqliteGammaStore;
        runner: ReturnType<typeof createRunner<any, any, any, any>>;
        setSend: (fn: (c: OutboxClaim) => Promise<SendReply>) => void;
      }) => Promise<void>;
    }> = [
      {
        name: "happy-path-with-deferred-approve",
        run: async ({ runner, setSend }) => {
          setSend(async (c) => {
            if (c.kind === "Checks.run_budget" || c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Bank.bank_payout") return { tag: "Paid", value: "rcpt-1" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 500 });
          runner.dispatch("p1", { kind: "Approve", payload: { who: "miguel", sig: "sig:p1:miguel", epoch: 1 }, eventId: "ev-a" });
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "rcpt-1" });
        },
      },
      {
        name: "two-early-approvals",
        run: async ({ runner, setSend }) => {
          setSend(async ({ kind }) => {
            if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
            if (kind === "Bank.bank_payout") return { tag: "Paid", value: "receipt" };
            throw new Error(kind);
          });
          runner.create("p1", { req: "p1", amount: 500 });
          for (const sig of ["invalid", "sig:p1:bob"]) {
            const result = runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig, epoch: 1 }, eventId: sig });
            assert.equal(result.deferred, true);
          }
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "receipt" });
        },
      },
      {
        name: "fail-fast-budget-fail-drains-compliance",
        run: async ({ runner, setSend }) => {
          setSend(async (c) => {
            if (c.kind === "Checks.run_budget") return { tag: "Fail", value: "over_budget" };
            if (c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Checks.cancel_compliance") return { tag: "Drained" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 500 });
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Rejected", value: "over_budget" });
        },
      },
      {
        name: "cancel-both-live-drains-both",
        run: async ({ runner, setSend }) => {
          setSend(async (c) => {
            if (c.kind === "Checks.cancel_budget" || c.kind === "Checks.cancel_compliance") return { tag: "Drained" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 500 });
          // Draining ignores Approve. Its replay must still consume the queued item.
          runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "sig:p1:bob", epoch: 1 }, eventId: "ev-a" });
          runner.dispatch("p1", { kind: "Cancel", eventId: "ev-c" });
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Cancelled" });
        },
      },
      {
        name: "retry-timer-pumped-at-cutoff",
        run: async ({ runner, advance, setSend }) => {
          let paid = 0;
          setSend(async ({ kind }) => {
            if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
            if (kind === "Bank.bank_payout") {
              paid++;
              return { tag: "TimedOut" };
            }
            if (kind === "Bank.bank_lookup") return { tag: "NotFound" };
            throw new Error(kind);
          });
          runner.create("p1", { req: "p1", amount: 500 });
          await runner.pumpUntilQuiescent("p1");
          runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "sig:p1:bob", epoch: 1 } });
          await runner.pumpUntilQuiescent("p1");
          assert.equal(runner.getState("p1")?.state.tag, "RetryWait");
          // The timer was eligible after five seconds. The worker returned six days later.
          advance(6 * DAY_MS);
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "NeedsReconciliation", value: "payout:p1" });
          assert.equal(paid, 1);
        },
      },
      {
        name: "8-day-outage-reconciling-needs-reconciliation",
        run: async ({ runner, advance, setSend }) => {
          setSend(async (c) => {
            if (c.kind === "Checks.run_budget" || c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Bank.bank_payout") {
              // Simulate crash/timeout then 8 days elapsing before bank_lookup completes
              advance(8 * DAY_MS);
              return { tag: "UncertainCrash" };
            }
            if (c.kind === "Bank.bank_lookup") return { tag: "NotFound" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 500 });
          await runner.pumpUntilQuiescent("p1");
          runner.dispatch("p1", { kind: "Approve", payload: { who: "miguel", sig: "sig:p1:miguel", epoch: 1 }, eventId: "ev-a" });
          await runner.pumpUntilQuiescent("p1");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "NeedsReconciliation", value: "payout:p1" });
        },
      },
    ];

    for (const sc of scenarios) {
      let now = 1_000_000;
      const trace: TraceStep[] = [];
      let sendFn: (c: OutboxClaim) => Promise<SendReply> = async () => ({ tag: "TimedOut" });
      const store = new SqliteGammaStore({
        dbPath: ":memory:",
        bootId: "trace-boot",
        nowMs: () => now,
        onTrace: (step) => trace.push(step),
      });
      const runner = createRunner(payoutFlowMachine, store, {
        execEmit: () => {},
        execSend: (c) => sendFn(c),
      });

      try {
        await sc.run({
          advance: (ms) => {
            now += ms;
          },
          store,
          runner,
          setSend: (fn) => {
            sendFn = fn;
          },
        });
      } finally {
        store.close();
      }

      const res = validatePayoutTraceInTlc(sc.name, trace);
      assert.equal(res.ok, true, `Trace validation failed for scenario "${sc.name}":\n${res.output}`);
      if (sc.name === "retry-timer-pumped-at-cutoff") {
        const final = trace.at(-1)!;
        assert.equal(final.eventKind, "RetryNow");
        const cutoff = 1_000_000 + 6 * DAY_MS;
        assert.equal(final.nowMs, cutoff);
        assert.equal(final.pastSafeUntil, false);
        const early = [...trace.slice(0, -1), { ...final, nowMs: cutoff - 1 }];
        const tampered = validatePayoutTraceInTlc("early-cutoff", early);
        assert.equal(tampered.ok, false);
        assert.match(tampered.output, /Deadlock reached/);
      }
      if (sc.name === "two-early-approvals") {
        const replays = trace.filter((step) => step.phase === "Replay");
        assert.deepEqual(replays.map((step) => step.stateTag), ["WaitingApproval", "Paying"]);
        // A lost replay must not be explained away as a fresh incoming approval.
        const missing = validatePayoutTraceInTlc("lost-replay", trace.filter((step) => step !== replays[0]));
        assert.equal(missing.ok, false);
        assert.match(missing.output, /Deadlock reached/);
      }
    }
  });

  it("Trace-validation Adapter Mutant PTV1: real SqliteGammaStore dropping cancel_compliance on Draining is REJECTED by TLC", () => {
    class M_DropCancelOutbox extends SqliteGammaStore {
      protected override persistTransitionInTx<S extends { readonly tag: string }>(
        id: string,
        schemaVer: number,
        expectedVer: number | null,
        nextAttemptId: number,
        res: any,
        isTerminal: boolean,
        now: number,
        contextJson?: string,
      ): void {
        const broken = res.nextState.tag === "Draining" ? { ...res, outboxCmds: [] } : res;
        super.persistTransitionInTx(id, schemaVer, expectedVer, nextAttemptId, broken, isTerminal, now, contextJson);
      }
    }

    const trace: TraceStep[] = [];
    const store = new M_DropCancelOutbox({
      dbPath: ":memory:",
      bootId: "bad-boot",
      nowMs: () => 1_000_000,
      onTrace: (s) => trace.push(s),
    });
    const runner = createRunner(payoutFlowMachine, store, {
      execEmit: () => {},
      execSend: async () => ({ tag: "Drained" }),
    });
    try {
      runner.create("p-bad", { req: "p-bad", amount: 100 });
      const claims = store.claimPendingOutbox("p-bad", 1_000_000);
      const budgetClaim = claims.find((c) => c.kind === "Checks.run_budget")!;
      runner.dispatch("p-bad", {
        kind: "Checks.run_budget::Fail",
        payload: "over_limit",
        attemptId: budgetClaim.attemptId,
        claimGen: budgetClaim.claimGen,
      });
    } finally {
      store.close();
    }

    // Real SQLite entered Draining with outbox = {} instead of {"Checks.cancel_compliance"} -> TLC rejects it!
    const res = validatePayoutTraceInTlc("mutant-ptv1-drop-cancel-outbox", trace);
    assert.equal(res.ok, false, "Expected TLC trace validation to reject real SQLite adapter dropping cancel_compliance!");
    assert.match(res.output, /Deadlock reached/);
  });
});
