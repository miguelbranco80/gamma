// Experiment 2 Language-Feature & Mutant Suite (`04-bench/exp2-payout/`):
// Tests every new language feature implemented beyond Experiment 1 against realistic bugs:
//   P1 (E0503): `sealed type ApprovalToken` capability firewall (forging outside `module Approval`)
//   P2 (E0110): Real expression type-checker catches type errors BEFORE `tsc`
//   P3 (E0109 + RefinementError): `where` refinements checked statically on constants AND at runtime
//   P4 (E0204 vs strict tsc): Parallel obligation leak — dropping hanging `compliance` on `Budget::Fail`
//   P5 (E0207): Cross-type linear close cheating (`close ch` inside `run_budget::Pass`)
//   P6 (E0209 + E0606): Borrowing `if let` blocks closing, moving, invalid tags, and mid-block transitions

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { RefinementError, SqliteGammaStore } from "@gamma/runtime";
import { createPayoutFlow } from "../src/generated/payout-flow.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const GAMMA_BIN = path.join(REPO_ROOT, "node_modules/.bin/gamma");
const TSC_BIN = path.join(REPO_ROOT, "node_modules/.bin/tsc");
const APPROVAL_SRC = path.join(ROOT, "approval.gamma");
const PAYOUT_SRC = path.join(ROOT, "payout.gamma");
const TS_BASELINE_SRC = path.join(ROOT, "ts-baseline/payout-flow.ts");

function runGammaCheckWithApproval(mutatedPayout: string): { status: number; output: string; elapsedMs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-exp2-mutant-"));
  fs.copyFileSync(APPROVAL_SRC, path.join(dir, "approval.gamma"));
  const file = path.join(dir, "payout.gamma");
  fs.writeFileSync(file, mutatedPayout, "utf8");
  try {
    const t0 = performance.now();
    const res = spawnSync(GAMMA_BIN, ["check", file], { encoding: "utf8" });
    return { status: res.status ?? 1, output: `${res.stdout}${res.stderr}`, elapsedMs: performance.now() - t0 };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkTsBaseline(mutatedTs: string): { status: number; output: string; elapsedMs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-exp2-ts-"));
  const baseDir = path.join(dir, "ts-baseline");
  fs.mkdirSync(baseDir, { recursive: true });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(baseDir, "payout-flow.ts"), mutatedTs, "utf8");
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        noImplicitReturns: true,
        noFallthroughCasesInSwitch: true,
        noUncheckedIndexedAccess: true,
        allowImportingTsExtensions: true,
        types: ["node"],
        skipLibCheck: true,
      },
      include: ["ts-baseline/**/*.ts"],
    }),
  );
  try {
    const t0 = performance.now();
    const res = spawnSync(TSC_BIN, ["-p", path.join(dir, "tsconfig.json"), "--noEmit"], { encoding: "utf8" });
    return { status: res.status ?? 1, output: `${res.stdout}${res.stderr}`, elapsedMs: performance.now() - t0 };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("Experiment 2: Language feature & mutant gate (P1-P6)", () => {
  const origGamma = fs.readFileSync(PAYOUT_SRC, "utf8");
  const origTs = fs.readFileSync(TS_BASELINE_SRC, "utf8");

  it("P1 (E0503): `sealed type ApprovalToken` blocks forging outside `module Approval` (while plain TS interface compiles)", () => {
    // 1. Forge ApprovalToken directly inside payout.gamma (bypassing `Approval.verify`) -> E0503!
    const forgedGamma = origGamma.replace(
      `    on Approve(a) =>\n      match Approval.verify(req, a.who, a.sig, a.epoch) {\n        Ok(token) => {\n          let key = "payout:" + req\n          let safe_until = now + 6d\n          emit Host.log("approval_accepted", req)\n          send Bank.bank_payout(token, amount, key, timeout: 10s, safe_until: safe_until)\n          enter Paying(PaymentV2 { token: token, key: key, attempts: 1, safe_until: safe_until })\n        }\n        Err(why) => {\n          emit Host.log_reason("approval_invalid", why)\n          stay WaitingApproval(w)\n        }\n      }`,
      `    on Approve(a) => {\n      let forged = ApprovalToken { req: req, approver: "hacker", epoch: 1 }\n      let key = "payout:" + req\n      let safe_until = now + 6d\n      send Bank.bank_payout(forged, amount, key, timeout: 10s, safe_until: safe_until)\n      enter Paying(PaymentV2 { token: forged, key: key, attempts: 1, safe_until: safe_until })\n    }`,
    );
    assert.notEqual(forgedGamma, origGamma, "P1 gamma mutation must change source");

    const gammaRes = runGammaCheckWithApproval(forgedGamma);
    assert.equal(gammaRes.status, 1, "Expected gamma check to reject forged sealed ApprovalToken");
    assert.match(gammaRes.output, /E0503/);
    assert.match(gammaRes.output, /ApprovalToken/);

    // 2. Same structural forgery in plain TS baseline compiles cleanly (structural typing allows forging!)
    const forgedTs = origTs.replace(
      `            const v = verifyApprovalBaseline(req, ev.payload.who, ev.payload.sig, ev.payload.epoch);\n            if (v.tag === "Err") {\n              return stay(state, [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: v.value } }]);\n            }`,
      `            const v = { tag: "Ok" as const, value: { req, approver: "hacker", epoch: 1 } };`,
    );
    assert.notEqual(forgedTs, origTs, "P1 TS mutation must change source");
    const tsRes = checkTsBaseline(forgedTs);
    assert.equal(tsRes.status, 0, `Expected plain TS structural interface to allow forging, got:\n${tsRes.output}`);
  });

  it("P2 (E0110): Real expression type-checker catches operator, field, and condition mismatches BEFORE tsc", () => {
    // P2a: String + Int inside pure `fn upgrade_payment`
    const badOp = origGamma.replace(`key:        "payout:" + req,`, `key:        "payout:" + 1,`);
    const resA = runGammaCheckWithApproval(badOp);
    assert.equal(resA.status, 1);
    assert.match(resA.output, /E0110/);

    // P2b: String literal passed into numeric field `attempts: Nat`
    const badField = origGamma.replace(`attempts: 1,`, `attempts: "one",`);
    const resB = runGammaCheckWithApproval(badField);
    assert.equal(resB.status, 1);
    assert.match(resB.output, /E0110/);

    // P2c: Non-Bool condition in `if`
    const badCond = origGamma.replace(`if p.attempts >= 5`, `if p.attempts`);
    const resC = runGammaCheckWithApproval(badCond);
    assert.equal(resC.status, 1);
    assert.match(resC.output, /E0110/);
  });

  it("P3 (E0109 + runtime RefinementError): `type Amount = Int where self > 0` enforced statically AND at host boundary", async () => {
    // P3a: Static constant check (`0` and `-5` rejected by `gamma check` with E0109)
    const zeroConst = origGamma.replace(
      `send Checks.run_budget(req, amount, timeout: 10s)`,
      `send Checks.run_budget(req, 0, timeout: 10s)`,
    );
    const resZero = runGammaCheckWithApproval(zeroConst);
    assert.equal(resZero.status, 1);
    assert.match(resZero.output, /E0109/);
    assert.match(resZero.output, /Amount/);

    const negConst = origGamma.replace(
      `send Checks.run_budget(req, amount, timeout: 10s)`,
      `send Checks.run_budget(req, -5, timeout: 10s)`,
    );
    const resNeg = runGammaCheckWithApproval(negConst);
    assert.equal(resNeg.status, 1);
    assert.match(resNeg.output, /E0109/);

    // P3b: Runtime host boundary enforcement via generated `createPayoutFlow` client -> throws RefinementError & commits 0 rows!
    const client = createPayoutFlow({
      db: ":memory:",
      bootId: "ref-1",
      nowMs: () => 1_000,
      externals: {
        Host: { log: () => {}, logReason: () => {} },
        Checks: {
          runBudget: async () => ({ tag: "Pass" }),
          cancelBudget: async () => ({ tag: "Drained" }),
          runCompliance: async () => ({ tag: "Pass" }),
          cancelCompliance: async () => ({ tag: "Drained" }),
        },
        Bank: {
          bankPayout: async () => ({ tag: "Paid", value: "r1" }),
          bankLookup: async () => ({ tag: "NotFound" }),
        },
      },
    });
    try {
      assert.throws(
        () => client.create("bad-zero", { req: "bad-zero", amount: 0 }),
        (err: unknown) => err instanceof RefinementError && err.typeName === "Amount",
      );
      assert.throws(
        () => client.create("bad-neg", { req: "bad-neg", amount: -50 }),
        (err: unknown) => err instanceof RefinementError && err.typeName === "Amount",
      );
      // Transaction rolled back cleanly: neither invalid row exists in SQLite
      assert.equal(client.get("bad-zero"), null);
      assert.equal(client.get("bad-neg"), null);
    } finally {
      await client.close();
    }
  });

  it("checks a computed amount before committing either outbox row and uses integer fees", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-command-"));
    try {
      fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(work, "node_modules"));
      fs.copyFileSync(APPROVAL_SRC, path.join(work, "approval.gamma"));
      for (const [name, amount] of [["good", "amount + 0"], ["bad", "amount - amount"]] as const) {
        const file = path.join(work, name + ".gamma");
        const ts = path.join(work, name + ".ts");
        const program = origGamma.replace("Checks.run_compliance(req, amount,", "Checks.run_compliance(req, " + amount + ",");
        assert.notEqual(program, origGamma);
        fs.writeFileSync(file, program + "\nfn ratio(n: Int, d: Int) -> Int { n / d }\n");
        const gen = spawnSync(GAMMA_BIN, ["build", file, ts], { encoding: "utf8" });
        assert.equal(gen.status, 0, gen.stderr);
        const compiled = await import(pathToFileURL(ts).href);
        assert.equal(compiled.ratio(10001, 100), 100);
        assert.equal(compiled.ratio(-101, 100), -1);
        assert.throws(() => compiled.ratio(1, 0), RangeError);
        const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: name });
        try {
          const submit = (amount: number) => store.createInstance(compiled.payoutFlowMachine, "a", { req: "a", amount });
          for (const invalid of [NaN, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
            assert.throws(() => submit(invalid), RefinementError);
          }
          if (name === "bad") {
            assert.throws(() => submit(77), RefinementError);
            assert.equal(store.getState("a"), null);
            assert.equal(store.db.prepare("SELECT * FROM outbox").all().length, 0);
          } else {
            submit(77);
            assert.deepEqual(store.claimPendingOutbox("a", 0).map(c => c.payload),
              [{ req: "a", amount: 77 }, { req: "a", amount: 77 }]);
          }
        } finally { store.close(); }
      }
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  });

  it("P4 (Deciding parallel obligation leak): dropping hanging `compliance` on `Budget::Fail` compiles in strict tsc, REJECTED by gamma check (E0204)", () => {
    // 1. Realistic parallel bug in TS baseline: Budget fails, developer skips Draining and enters Rejected directly (stranding live compliance!)
    const leakyTs = origTs.replace(
      `          case "Checks.run_budget::Fail": {\n            if (s.budget.tag === "None") return stay(state);\n            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }];\n            if (s.compliance.tag === "Some") {\n              return enter(\n                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target: { tag: "ToRejected", value: ev.payload } } },\n                emits,\n                [{ attemptId: allocAttemptId(), kind: "Checks.cancel_compliance", payload: { req, checkId: s.compliance.value.checkId }, readonly: false, timeoutMs: 5_000 }],\n              );\n            }\n            return enter({ tag: "Rejected", value: ev.payload }, emits);\n          }`,
      `          case "Checks.run_budget::Fail": {\n            if (s.budget.tag === "None") return stay(state);\n            // BUG: fail-fast straight to Rejected, forgetting still-running Compliance check!\n            return enter({ tag: "Rejected", value: ev.payload }, [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }]);\n          }`,
    );
    assert.notEqual(leakyTs, origTs, "P4 TS mutation must change source");

    // 2. Exact same bug in payout.gamma: close `bh`, jump straight to `enter Rejected(why)` forgetting `s.compliance`!
    const leakyGamma = origGamma.replace(
      /^    on Checks\.run_budget::Fail\(why\) =>[\s\S]*?(?=\n\n    on Checks\.run_compliance::Fail)/m,
      `    on Checks.run_budget::Fail(why) =>\n      match s.budget {\n        Some(bh) => {\n          close bh\n          emit Host.log_reason("budget_failed", why)\n          enter Rejected(why)\n        }\n        None => stay Checking(s)\n      }`,
    );
    assert.notEqual(leakyGamma, origGamma, "P4 gamma mutation must change source");

    const tsRes = checkTsBaseline(leakyTs);
    const gammaRes = runGammaCheckWithApproval(leakyGamma);

    // Strict TypeScript + assertNever compiles the hanging-check leak silently!
    assert.equal(tsRes.status, 0, `Expected strict tsc to compile parallel leak silently, got:\n${tsRes.output}`);

    // Flat Bet 1 linear checker rejects the dropped `s.compliance` handle immediately with E0204!
    assert.equal(gammaRes.status, 1, "Expected gamma check to reject dropped parallel compliance handle");
    assert.match(gammaRes.output, /E0204/);
    assert.match(gammaRes.output, /compliance/);
  });

  it("P5 (E0207): cross-type linear close cheating (`close ch` inside `run_budget::Pass`) rejected statically", () => {
    // Attempt to close `ComplianceCheckHandle` (`ch`) inside `on Checks.run_budget::Pass` (which only closes `BudgetCheckHandle`)
    const crossClose = origGamma.replace(
      `          match s.compliance {\n            Some(ch) => stay Checking { budget: None, compliance: Some(ch) }\n            None     => enter WaitingApproval { notes: None }\n          }`,
      `          match s.compliance {\n            Some(ch) => {\n              close ch\n              enter WaitingApproval { notes: None }\n            }\n            None     => enter WaitingApproval { notes: None }\n          }`,
    );
    assert.notEqual(crossClose, origGamma, "P5 mutation must change source");

    const res = runGammaCheckWithApproval(crossClose);
    assert.equal(res.status, 1);
    assert.match(res.output, /E0207/);
    assert.match(res.output, /ComplianceCheckHandle/);
  });

  it("P6 (E0209 + E0606): borrowing `if let` blocks closing, moving, invalid tags, and mid-block transitions", () => {
    // P6a: Attempting `close bh` inside `if let Some(bh) = s.budget` -> rejected with E0209!
    const closeBorrowed = origGamma.replace(
      `      if let Some(bh) = s.budget {\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
      `      if let Some(bh) = s.budget {\n        close bh\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
    );
    assert.notEqual(closeBorrowed, origGamma, "P6a mutation must change source");
    const resA = runGammaCheckWithApproval(closeBorrowed);
    assert.equal(resA.status, 1);
    assert.match(resA.output, /E0209/);

    // P6b: Attempting to move/duplicate borrowed `bh` via `let stolen = bh` -> rejected with E0209!
    const moveBorrowed = origGamma.replace(
      `      if let Some(bh) = s.budget {\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
      `      if let Some(bh) = s.budget {\n        let stolen = bh\n        send Checks.cancel_budget(req, stolen.check_id, timeout: 5s)\n      }`,
    );
    assert.notEqual(moveBorrowed, origGamma, "P6b mutation must change source");
    const resB = runGammaCheckWithApproval(moveBorrowed);
    assert.equal(resB.status, 1);
    assert.match(resB.output, /E0209/);

    // P6c: Attempting to move outer linear `s.compliance` inside `if let Some(bh) = s.budget` -> rejected with E0209!
    const moveOuter = origGamma.replace(
      `      if let Some(bh) = s.budget {\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
      `      if let Some(bh) = s.budget {\n        let stolen = s.compliance\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
    );
    assert.notEqual(moveOuter, origGamma, "P6c mutation must change source");
    const resC = runGammaCheckWithApproval(moveOuter);
    assert.equal(resC.status, 1);
    assert.match(resC.output, /E0209/);

    // P6d: Unknown variant tag in `if let` -> rejected with E0606!
    const badTag = origGamma.replace(`if let Some(bh) = s.budget`, `if let Bogus(bh) = s.budget`);
    assert.notEqual(badTag, origGamma, "P6d mutation must change source");
    const resD = runGammaCheckWithApproval(badTag);
    assert.equal(resD.status, 1);
    assert.match(resD.output, /E0606/);

    // P6e: `enter` inside non-terminating `if let` -> rejected cleanly by parser!
    const badTransition = origGamma.replace(
      `      if let Some(bh) = s.budget {\n        send Checks.cancel_budget(req, bh.check_id, timeout: 5s)\n      }`,
      `      if let Some(bh) = s.budget {\n        enter Cancelled\n      }`,
    );
    assert.notEqual(badTransition, origGamma, "P6e mutation must change source");
    const resE = runGammaCheckWithApproval(badTransition);
    assert.equal(resE.status, 1);
    assert.match(resE.output, /not allowed inside non-terminating `if let`/);
  });
});
