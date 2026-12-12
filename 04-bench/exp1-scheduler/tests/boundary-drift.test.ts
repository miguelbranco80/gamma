// Typed Host-Boundary & Managed-Client Verification Suite:
// Proves that the `sqlc`-style generated `createTaskScheduler(...)` client eliminates
// the untyped `.gamma` <-> TypeScript seam AND safely coordinates graceful shutdown:
//   1. B1: Renaming an `external` reply in `scheduler.gamma` immediately fails `tsc` in `src/server.ts`.
//   2. B2: Changing a caller `event` payload in `scheduler.gamma` immediately fails `tsc` in `src/server.ts`.
//   3. Typed store errors (`InstanceAlreadyExistsError`, `InstanceNotFoundError`).
//   4. Graceful `tasks.close()` mid-flight aborts `ctx.signal` and leaves SQLite outbox `Dispatched`
//      (even if the handler catches AbortError and returns `TimedOut`), preserving recovery semantics.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  InstanceAlreadyExistsError,
  InstanceNotFoundError,
  NONE,
  SqliteGammaStore,
} from "@gamma/runtime";
import { createTaskScheduler } from "../src/generated/task-scheduler.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const TSC_BIN = path.join(REPO_ROOT, "node_modules/.bin/tsc");
const GAMMA_BIN = path.join(REPO_ROOT, "node_modules/.bin/gamma");
const ORIG_GAMMA = fs.readFileSync(path.join(ROOT, "scheduler.gamma"), "utf8");
const ORIG_SERVER = fs.readFileSync(path.join(ROOT, "src/server.ts"), "utf8");

function buildGammaAndTypecheckServer(mutatedGamma: string): {
  gammaStatus: number;
  gammaOutput: string;
  tscStatus: number;
  tscOutput: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-boundary-drift-"));
  try {
    const gammaFile = path.join(dir, "scheduler.gamma");
    const srcDir = path.join(dir, "src");
    const genFile = path.join(srcDir, "generated/task-scheduler.ts");
    fs.mkdirSync(path.dirname(genFile), { recursive: true });
    fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"));
    fs.writeFileSync(gammaFile, mutatedGamma, "utf8");
    fs.writeFileSync(path.join(srcDir, "server.ts"), ORIG_SERVER, "utf8");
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
        include: ["src/**/*.ts"],
      }),
    );

    const buildRes = spawnSync(GAMMA_BIN, ["build", gammaFile, genFile], { encoding: "utf8" });
    const gammaOutput = `${buildRes.stdout}${buildRes.stderr}`;
    if ((buildRes.status ?? 1) !== 0) {
      return { gammaStatus: buildRes.status ?? 1, gammaOutput, tscStatus: -1, tscOutput: "" };
    }

    const tscRes = spawnSync(TSC_BIN, ["-p", path.join(dir, "tsconfig.json"), "--noEmit"], { encoding: "utf8" });
    return {
      gammaStatus: 0,
      gammaOutput,
      tscStatus: tscRes.status ?? 1,
      tscOutput: `${tscRes.stdout}${tscRes.stderr}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("Typed host boundary (`createTaskScheduler`) & managed runtime guarantees", () => {
  it("Boundary Drift B1: renaming external reply `Done` -> `Succeeded` in scheduler.gamma breaks `tsc` in src/server.ts", () => {
    const mutated = ORIG_GAMMA
      .replace("-> Done(String)   closes ChildHandle", "-> Succeeded(String) closes ChildHandle")
      .replace("on ChildRuntime.run_child::Done(output) => {", "on ChildRuntime.run_child::Succeeded(output) => {");

    const res = buildGammaAndTypecheckServer(mutated);
    assert.equal(res.gammaStatus, 0, `Expected mutated scheduler.gamma to build cleanly:\n${res.gammaOutput}`);
    assert.notEqual(res.tscStatus, 0, "Expected tsc to reject stale `{ tag: \"Done\" }` in src/server.ts");
    assert.match(res.tscOutput, /server\.ts/);
    assert.match(res.tscOutput, /Done/);
  });

  it("Boundary Drift B2: changing `Approve` event payload in scheduler.gamma breaks `tsc` in src/server.ts", () => {
    const mutated = ORIG_GAMMA
      .replace("  Approve(String)\n", "  Approve { approver: String, ticket: String }\n")
      .replace(
        "    on Approve(approver) => {\n      emit Host.log(\"task_completed\", task_id)\n      enter Completed { result: w.result, approver: approver }\n    }",
        "    on Approve(a) => {\n      emit Host.log(\"task_completed\", task_id)\n      enter Completed { result: w.result, approver: a.approver }\n    }",
      );

    const res = buildGammaAndTypecheckServer(mutated);
    assert.equal(res.gammaStatus, 0, `Expected mutated scheduler.gamma to build cleanly:\n${res.gammaOutput}`);
    assert.notEqual(res.tscStatus, 0, "Expected tsc to reject stale `tasks.approve(taskId, approver)` in src/server.ts");
    assert.match(res.tscOutput, /server\.ts/);
    assert.match(res.tscOutput, /approver|string/);
  });

  it("Typed runtime errors: throws InstanceAlreadyExistsError on duplicate create and InstanceNotFoundError on missing id", async () => {
    const tasks = createTaskScheduler({
      db: ":memory:",
      bootId: "test-errors",
      externals: {
        Host: { log: () => {}, logReason: () => {} },
        ChildRuntime: {
          runChild: async () => ({ tag: "Done", value: "ok" }),
          probeChild: async () => ({ tag: "NotFound" }),
          cancelChild: async () => ({ tag: "Drained" }),
        },
      },
    });

    try {
      tasks.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
      assert.throws(
        () => tasks.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE }),
        (err: unknown) => err instanceof InstanceAlreadyExistsError && err.instanceId === "t1",
      );
      assert.throws(
        () => tasks.approve("missing-id", "alice"),
        (err: unknown) => err instanceof InstanceNotFoundError && err.instanceId === "missing-id",
      );
    } finally {
      await tasks.close();
    }
  });

  it("Graceful shutdown: tasks.close() aborts ctx.signal and leaves outbox Dispatched without committing a fake TimedOut", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-shutdown-"));
    const dbPath = path.join(dir, "state.sqlite");

    let sendStarted!: () => void;
    const sendStartedPromise = new Promise<void>((resolve) => {
      sendStarted = resolve;
    });
    let observedAbort = false;

    const tasks = createTaskScheduler({
      db: dbPath,
      bootId: "boot-shutdown-1",
      externals: {
        Host: { log: () => {}, logReason: () => {} },
        ChildRuntime: {
          async runChild(_args, ctx) {
            sendStarted();
            // Simulate a host adapter that catches AbortError and naively returns `TimedOut`.
            // `@gamma/runtime` must STILL intercept graceful shutdown and leave outbox Dispatched!
            await new Promise<void>((resolve) => {
              if (ctx.signal.aborted) {
                observedAbort = true;
                resolve();
                return;
              }
              ctx.signal.addEventListener(
                "abort",
                () => {
                  observedAbort = true;
                  resolve();
                },
                { once: true },
              );
            });
            return { tag: "TimedOut" };
          },
          probeChild: async () => ({ tag: "NotFound" }),
          cancelChild: async () => ({ tag: "Drained" }),
        },
      },
    });

    try {
      tasks.start();
      tasks.create("t-shut", { taskId: "t-shut", childId: "c-shut", safeWindowMs: NONE });
      await sendStartedPromise;

      await tasks.close();
      assert.equal(observedAbort, true, "Expected tasks.close() to abort ctx.signal");

      // Re-open the SQLite file as a fresh boot and verify the row stayed Dispatched (zero fake TimedOut/probe).
      const store2 = new SqliteGammaStore({ dbPath, bootId: "boot-shutdown-2" });
      try {
        const cur = store2.getState<{ tag: string }>("t-shut");
        assert.equal(cur?.state.tag, "Running");
        const rows = store2.db
          .prepare(`SELECT kind, status, boot_id FROM outbox WHERE instance_id = ? ORDER BY attempt_id ASC`)
          .all("t-shut") as Array<{ kind: string; status: string; boot_id: string }>;
        assert.deepEqual(
          rows.map((r) => ({ ...r })),
          [{ kind: "ChildRuntime.run_child", status: "Dispatched", boot_id: "boot-shutdown-1" }],
        );
        assert.deepEqual(store2.deriveWake("t-shut"), { kind: "RunnableNow", reason: "abandoned_dispatched" });
      } finally {
        store2.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
