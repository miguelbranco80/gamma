// Benchmark: measures save-to-diagnostic latency (`tsc --noEmit` vs `gamma-bet1 check` / `build`)
// and file-backed SQLite (`WAL`, `synchronous=FULL`) durable acceptance latency separately from effect completion.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gammaGeneratedScheduler } from "../gamma-bet1-flat/generated/task-scheduler.ts";
import { createRunner } from "../runner/runner.ts";
import { SqliteGammaStore } from "../runner/sqlite-store.ts";
import { NONE } from "../runner/types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const TSC_BIN = path.join(ROOT, "node_modules/.bin/tsc");
const GAMMA_BIN = path.join(ROOT, "gamma-bet1-flat/target/release/gamma-bet1");
const GAMMA_SRC = path.join(ROOT, "gamma-bet1-flat/scheduler.gamma");

function stats(samples: number[]): { p50: number; p95: number; mean: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)]!;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return { p50, p95, mean };
}

function benchCmd(bin: string, args: string[], runs: number): number[] {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const res = spawnSync(bin, args, { encoding: "utf8" });
    const dt = performance.now() - t0;
    if (res.status !== 0) {
      throw new Error(`Command failed: ${bin} ${args.join(" ")}\n${res.stderr}`);
    }
    times.push(dt);
  }
  return times;
}

async function main() {
  console.log("=== 1. Save-to-diagnostic & build latency (cold process spawn, 10 runs) ===");
  const tmpOut = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gamma-bench-out-")), "out.ts");

  const gammaCheckTimes = benchCmd(GAMMA_BIN, ["check", GAMMA_SRC], 10);
  const gammaBuildTimes = benchCmd(GAMMA_BIN, ["build", GAMMA_SRC, tmpOut], 10);
  const tscTimes = benchCmd(TSC_BIN, ["-p", path.join(ROOT, "tsconfig.json"), "--noEmit"], 5);

  const gc = stats(gammaCheckTimes);
  const gb = stats(gammaBuildTimes);
  const tc = stats(tscTimes);
  console.log(`gamma-bet1 check: p50=${gc.p50.toFixed(2)}ms  p95=${gc.p95.toFixed(2)}ms  (NFR < 100ms)`);
  console.log(`gamma-bet1 build: p50=${gb.p50.toFixed(2)}ms  p95=${gb.p95.toFixed(2)}ms  (NFR < 200ms)`);
  console.log(`tsc --noEmit:     p50=${tc.p50.toFixed(2)}ms  p95=${tc.p95.toFixed(2)}ms`);

  console.log("\n=== 2. File-backed SQLite latency (PRAGMA journal_mode=WAL, synchronous=FULL) ===");
  const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gamma-bench-db-")), "bench.sqlite");
  const store = new SqliteGammaStore({ dbPath, bootId: "bench-1", nowMs: () => 1_000_000 });
  const mode = store.db.prepare("PRAGMA journal_mode").get();
  const sync = store.db.prepare("PRAGMA synchronous").get();
  console.log("Pinned SQLite settings:", JSON.stringify({ mode, sync }));

  const runner = createRunner(gammaGeneratedScheduler, store, {
    execEmit: () => {},
    execSend: async () => ({ tag: "Done", value: { output: "ok" } }),
  });

  const createTimes: number[] = [];
  const dispatchTimes: number[] = [];
  const pumpTimes: number[] = [];

  const N = 100;
  for (let i = 0; i < N; i++) {
    const id = `task-${i}`;
    const t0 = performance.now();
    runner.create(id, { taskId: id, childId: `child-${i}`, safeWindowMs: NONE });
    createTimes.push(performance.now() - t0);

    const t1 = performance.now();
    runner.dispatch(id, { kind: "Ping" });
    dispatchTimes.push(performance.now() - t1);

    const t2 = performance.now();
    await runner.pumpUntilQuiescent(id);
    pumpTimes.push(performance.now() - t2);
  }

  const cs = stats(createTimes);
  const ds = stats(dispatchTimes);
  const ps = stats(pumpTimes);
  console.log(`create() durable acceptance (N=${N}):   p50=${cs.p50.toFixed(2)}ms  p95=${cs.p95.toFixed(2)}ms`);
  console.log(`dispatch() durable acceptance (N=${N}): p50=${ds.p50.toFixed(2)}ms  p95=${ds.p95.toFixed(2)}ms`);
  console.log(`pump() incl. in-mem stub send (N=${N}): p50=${ps.p50.toFixed(2)}ms  p95=${ps.p95.toFixed(2)}ms`);
  store.close();
}

main();
