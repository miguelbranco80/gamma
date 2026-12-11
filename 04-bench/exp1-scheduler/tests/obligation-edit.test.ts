// THE DECIDING EXPERIMENT (Experiment 1):
// Apply the EXACT SAME realistic obligation-dropping cancellation edit (`ForceCancel`)
// to BOTH:
//   1. `ts-baseline/task-scheduler.ts` (strict exhaustive TypeScript + assertNever)
//   2. `scheduler.gamma` (flat Bet 1 checked by the `gamma` CLI)
//
// Measure whether strict TypeScript catches a realistic edit that strands a live child,
// vs. whether `gamma check` rejects it at edit time — and verify both accept the fixed edit.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const TSC_BIN = path.join(REPO_ROOT, "node_modules/.bin/tsc");
const GAMMA_BIN = path.join(REPO_ROOT, "node_modules/.bin/gamma");

function checkTsSource(mutatedTs: string): { status: number; output: string; elapsedMs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-ts-edit-"));
  const baseDir = path.join(dir, "ts-baseline");
  fs.mkdirSync(baseDir, { recursive: true });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(baseDir, "task-scheduler.ts"), mutatedTs, "utf8");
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
    const elapsedMs = performance.now() - t0;
    return { status: res.status ?? 1, output: `${res.stdout}${res.stderr}`, elapsedMs };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkGammaSource(mutatedGamma: string): { status: number; output: string; elapsedMs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-edit-"));
  const file = path.join(dir, "scheduler.gamma");
  fs.writeFileSync(file, mutatedGamma, "utf8");

  try {
    const t0 = performance.now();
    const res = spawnSync(GAMMA_BIN, ["check", file], { encoding: "utf8" });
    const elapsedMs = performance.now() - t0;
    return { status: res.status ?? 1, output: `${res.stdout}${res.stderr}`, elapsedMs };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("Deciding edit experiment: adding `ForceCancel` that accidentally strands live child", () => {
  const origTs = fs.readFileSync(path.join(ROOT, "ts-baseline/task-scheduler.ts"), "utf8");
  const origGamma = fs.readFileSync(path.join(ROOT, "scheduler.gamma"), "utf8");

  it("BUGGY edit (strands live child): strict tsc SILENTLY PASSES, while `gamma check` REJECTS with E0204", () => {
    // 1. Add ForceCancel event to TypeScript baseline, carelessly entering Cancelled directly from Running (stranding r.child!)
    const buggyTs = origTs
      .replace(`  | { readonly kind: "Cancel" }`, `  | { readonly kind: "Cancel" }\n  | { readonly kind: "ForceCancel" }`)
      .replace(
        `          case "Cancel":`,
        `          case "ForceCancel":\n            // BUG: developer forgets to drain live r.child and jumps straight to terminal Cancelled!\n            return {\n              nextState: { tag: "Cancelled" },\n              entered: true,\n              emits: [{ kind: "Host.log", payload: { event: "force_cancelled", taskId } }],\n              outboxCmds: [],\n              cancelledAttempts: [],\n              timers: [],\n            };\n\n          case "Cancel":`,
      )
      .replace(
        `          case "Cancel":\n          case "Approve":`,
        `          case "Cancel":\n          case "ForceCancel":\n          case "Approve":`,
      )
      .replace(
        `          case "ApprovalExpired":\n            return {\n              nextState: { tag: "TimedOut"`,
        `          case "ForceCancel":\n            return stay(state);\n\n          case "ApprovalExpired":\n            return {\n              nextState: { tag: "TimedOut"`,
      );

    // 2. Apply the EXACT SAME buggy ForceCancel edit to flat Bet 1
    const buggyGamma = origGamma
      .replace(`  Cancel\n`, `  Cancel\n  ForceCancel\n`)
      .replace(
        `    on Cancel => {`,
        `    on ForceCancel => {\n      emit Host.log("force_cancelled", task_id)\n      enter Cancelled\n    }\n\n    on Cancel => {`,
      )
      .replace(`    ignore Cancel, Approve,`, `    ignore Cancel, ForceCancel, Approve,`)
      .replace(`    ignore RetryChild, Ping`, `    ignore ForceCancel, RetryChild, Ping`);

    const tsRes = checkTsSource(buggyTs);
    const gammaRes = checkGammaSource(buggyGamma);

    // Strict TypeScript with assertNever compiles the live-child leak cleanly (exit 0)!
    assert.equal(tsRes.status, 0, `Expected tsc to compile buggy edit silently, got:\n${tsRes.output}`);

    // Flat Bet 1 checker catches the dropped linear obligation at edit time (exit 1, E0204)!
    assert.equal(gammaRes.status, 1, `Expected gamma check to reject buggy edit`);
    assert.match(gammaRes.output, /E0204/);
    assert.match(gammaRes.output, /r\.child/);
  });

  it("FIXED edit (routes ForceCancel through durable Draining): BOTH tsc and `gamma check` pass cleanly", () => {
    const fixedTs = origTs
      .replace(`  | { readonly kind: "Cancel" }`, `  | { readonly kind: "Cancel" }\n  | { readonly kind: "ForceCancel" }`)
      .replace(`          case "Cancel":`, `          case "ForceCancel":\n          case "Cancel":`)
      .replace(
        `          case "Cancel":\n          case "Approve":`,
        `          case "Cancel":\n          case "ForceCancel":\n          case "Approve":`,
      )
      .replace(
        `          case "ApprovalExpired":\n            return {\n              nextState: { tag: "TimedOut"`,
        `          case "ForceCancel":\n            return stay(state);\n\n          case "ApprovalExpired":\n            return {\n              nextState: { tag: "TimedOut"`,
      );

    const fixedGamma = origGamma
      .replace(`  Cancel\n`, `  Cancel\n  ForceCancel\n`)
      .replace(`    on Cancel => {`, `    on Cancel | ForceCancel => {`)
      .replace(`    ignore Cancel, Approve,`, `    ignore Cancel, ForceCancel, Approve,`)
      .replace(`    ignore RetryChild, Ping`, `    ignore ForceCancel, RetryChild, Ping`);

    const tsRes = checkTsSource(fixedTs);
    const gammaRes = checkGammaSource(fixedGamma);

    assert.equal(tsRes.status, 0, `Expected fixed TS to pass tsc:\n${tsRes.output}`);
    assert.equal(gammaRes.status, 0, `Expected fixed Gamma to pass check:\n${gammaRes.output}`);
  });
});
