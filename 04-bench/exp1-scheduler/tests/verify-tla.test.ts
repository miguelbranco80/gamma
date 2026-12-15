// Single-source TLA+ / TLC verification suite (`gamma tla` -> real TLC model checker).
// Proves BOTH:
//   1. Unmodified `scheduler.gamma` passes deadlock, TypeOK, safety invariants, and temporal liveness (`~>`).
//   2. Realistic logic & liveness bugs that PASS BOTH `tsc --noEmit` AND `gamma check`
//      are caught automatically by TLC from the exact same `.gamma` source!

import assert from "node:assert/strict";
import { modelCheck } from "../../tlc.ts";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const GAMMA_BIN = path.join(REPO_ROOT, "node_modules/.bin/gamma");
const GAMMA_SRC = path.join(ROOT, "scheduler.gamma");
const TLC_JAR = process.env.TLC_JAR ?? path.join(REPO_ROOT, "tools/tla2tools.jar");

function compileAndRunTlc(gammaSource: string): {
  checkStatus: number;
  checkOutput: string;
  tlcStatus: number;
  tlcOutput: string;
} {
  assert.ok(fs.existsSync(TLC_JAR), `tla2tools.jar not found at ${TLC_JAR} (set TLC_JAR env var)`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-tlc-"));
  try {
    const srcFile = path.join(workDir, "scheduler.gamma");
    const tlaDir = path.join(workDir, "tla");
    fs.writeFileSync(srcFile, gammaSource, "utf8");

    const chk = spawnSync(GAMMA_BIN, ["check", srcFile], { encoding: "utf8" });
    const checkOutput = `${chk.stdout}${chk.stderr}`;
    if ((chk.status ?? 1) !== 0) {
      return { checkStatus: chk.status ?? 1, checkOutput, tlcStatus: -1, tlcOutput: "" };
    }

    const gen = spawnSync(GAMMA_BIN, ["tla", srcFile, tlaDir], { encoding: "utf8" });
    assert.equal(gen.status, 0, `gamma tla failed:\n${gen.stderr}`);

    return {
      checkStatus: 0,
      checkOutput,
      ...modelCheck(TLC_JAR, path.join(tlaDir, "TaskScheduler.tla"), path.join(tlaDir, "TaskScheduler.cfg")),
    };
  } finally { fs.rmSync(workDir, { recursive: true, force: true }); }
}

describe("Single-source TLA+ / TLC verification (generated directly from scheduler.gamma AST)", () => {
  const origGamma = fs.readFileSync(GAMMA_SRC, "utf8");

  it("clean scheduler.gamma passes TLC: 0 deadlocks, all safety invariants and 3 temporal liveness properties hold", () => {
    const res = compileAndRunTlc(origGamma);
    assert.equal(res.checkStatus, 0, res.checkOutput);
    assert.equal(res.tlcStatus, 0, `Expected TLC to pass cleanly, got:\n${res.tlcOutput}`);
    assert.match(res.tlcOutput, /Model checking completed\. No error has been found\./);
  });

  it("removing the manual retry cutoff admits an infinite series of fresh timers", () => {
    const mutated = origGamma.replace(/on RetryChild =>[\s\S]*?} else \{/, "on RetryChild => {");
    assert.notEqual(mutated, origGamma);
    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, res.checkOutput);
    assert.notEqual(res.tlcStatus, 0);
    assert.match(res.tlcOutput, /Live_running_eventually_progresses/);
    assert.match(res.tlcOutput, /Step_Running_RetryChild/);
  });

  it("TLC Liveness Mutant T1 (Draining livelock on Drained): PASSES gamma check, CAUGHT by TLC liveness", () => {
    // Realistic bug: developer forgets to close/exit Draining on `Drained` and accidentally loops `stay Draining(d)`.
    // Linear types stay satisfied (`d.child` is preserved!), exhaustiveness passes — only TLC catches the livelock!
    const mutated = origGamma.replace(
      `    on ChildRuntime.cancel_child::Drained => {\n      close d.child\n      match d.target {\n        ToCancelled => {\n          emit Host.log("task_cancelled", task_id)\n          enter Cancelled\n        }\n        ToTimedOut => {\n          emit Host.log("task_timed_out", task_id)\n          enter TimedOut("run_timeout")\n        }\n      }\n    }`,
      `    on ChildRuntime.cancel_child::Drained => {\n      send ChildRuntime.cancel_child(task_id, d.child.child_id, timeout: 5s)\n      emit Host.log("bug_drain_loop", task_id)\n      stay Draining(d)\n    }`,
    );
    assert.notEqual(mutated, origGamma, "mutation T1 must change source");

    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, `Expected gamma check to pass T1 (linear preserved), got:\n${res.checkOutput}`);
    assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject Draining livelock T1!");
    assert.match(res.tlcOutput, /Live_draining_eventually_finishes/);
  });

  it("TLC Safety Mutant T2 (skip WaitingApproval -> auto-Completed): PASSES gamma check, CAUGHT by TLC invariant", () => {
    // Realistic business-logic bug: `run_child::Done` validly closes `r.child`, then jumps straight to Completed
    // without waiting for `Approve`! Passes static linear & type checks — caught immediately by TLC!
    const mutated = origGamma.replace(
      `      enter WaitingApproval { result: output, notes: r.notes }`,
      `      enter Completed { result: output, approver: "auto-bypass" }`,
    );
    assert.notEqual(mutated, origGamma, "mutation T2 must change source");

    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, `Expected gamma check to pass T2 (r.child closed validly), got:\n${res.checkOutput}`);
    assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject unapproved Completed T2!");
    assert.match(res.tlcOutput, /Invariant Inv_completed_requires_approval is violated/);
  });

  it("TLC Liveness Mutant T3 (WaitingApproval timer stays stuck): PASSES gamma check, CAUGHT by TLC liveness", () => {
    // Realistic bug: ApprovalExpired logs and stays in WaitingApproval instead of timing out.
    const mutated = origGamma.replace(
      `    on ApprovalExpired => {\n      emit Host.log("approval_expired", task_id)\n      enter TimedOut("approval_expired")\n    }`,
      `    on ApprovalExpired => {\n      emit Host.log("approval_expired", task_id)\n      stay WaitingApproval(w)\n    }`,
    );
    assert.notEqual(mutated, origGamma, "mutation T3 must change source");

    const res = compileAndRunTlc(mutated);
    assert.equal(res.checkStatus, 0, `Expected gamma check to pass T3, got:\n${res.checkOutput}`);
    assert.notEqual(res.tlcStatus, 0, "Expected TLC to reject stuck WaitingApproval T3!");
    assert.match(res.tlcOutput, /Live_approval_eventually_finishes/);
  });
});
