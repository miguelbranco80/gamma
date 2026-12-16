import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { startChildWorker } from "../src/child-worker.ts";
import { startSchedulerServer } from "../src/server.ts";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(TESTS_DIR, "../src/server.ts");

function makeTmpDb(prefix: string): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, "scheduler.sqlite") };
}

async function httpJson<T>(url: string, method: "GET" | "POST", body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | false>,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${label} after ${timeoutMs}ms${lastErr ? ` (last error: ${String(lastErr)})` : ""}`,
  );
}

interface SpawnedServer {
  readonly proc: ChildProcess;
  readonly url: string;
  readonly stderr: () => string;
}

async function spawnServerProcess(opts: {
  dbPath: string;
  workerUrl: string;
  bootId: string;
}): Promise<SpawnedServer> {
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      PORT: "0",
      DB_PATH: opts.dbPath,
      WORKER_URL: opts.workerUrl,
      BOOT_ID: opts.bootId,
      QUIET: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";

  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Server process (${opts.bootId}) timed out before LISTENING. stderr=${stderrBuf}`));
    }, 5_000);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const m = stdoutBuf.match(/LISTENING (http:\/\/\S+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    proc.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Server process (${opts.bootId}) exited early (code=${String(code)}, signal=${String(signal)}). stderr=${stderrBuf}`,
        ),
      );
    });
  });

  return { proc, url, stderr: () => stderrBuf };
}

async function waitForExit(proc: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return { code: proc.exitCode, signal: proc.signalCode };
  }
  return await new Promise((resolve) => {
    proc.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

describe("TaskScheduler HTTP + SQLite + SIGKILL host integration (src/)", () => {
  it("rejects malformed windows and never starts a child past the clock range", async () => {
    const { dir, dbPath } = makeTmpDb("gamma-ex-window-");
    const worker = await startChildWorker();
    const srv = await startSchedulerServer({ dbPath, workerUrl: worker.url, bootId: "window", quiet: true });
    const create = (safeWindowMs: number) => httpJson<{ state: { tag: string; value: string } }>(
      `${srv.url}/tasks`, "POST", { taskId: "job", childId: "child", safeWindowMs },
    );
    try {
      for (const n of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal((await create(n)).status, 400);
      const created = await create(Number.MAX_SAFE_INTEGER);
      assert.equal(created.status, 202);
      assert.deepEqual(created.data.state, { tag: "TimedOut", value: "window_out_of_range" });
      assert.equal(worker.getStats().jobs["child"], undefined);
    } finally {
      await srv.close();
      await worker.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("1. HTTP lifecycle: creates task, defers early Approve, deduplicates eventId, and replays to Completed", async () => {
    const { dir, dbPath } = makeTmpDb("gamma-ex-happy-");
    const worker = await startChildWorker();
    worker.setConfig({ holdRunReply: true });
    const srv = await startSchedulerServer({ dbPath, workerUrl: worker.url, bootId: "boot-happy", quiet: true });

    try {
      const created = await httpJson<{ state: { tag: string }; version: number }>(
        `${srv.url}/tasks`,
        "POST",
        { taskId: "task-1", childId: "child-1" },
      );
      assert.equal(created.status, 202);
      assert.equal(created.data.state.tag, "Running");

      // Duplicate create returns 409 Conflict.
      const dupCreate = await httpJson<{ error: string }>(`${srv.url}/tasks`, "POST", {
        taskId: "task-1",
        childId: "child-1",
      });
      assert.equal(dupCreate.status, 409);

      // Wait until the background pump dispatches `/run` over real HTTP to the worker.
      await waitFor("worker runCount === 1", async () => worker.getStats().jobs["child-1"]?.runCount === 1);

      // Early Approve arrives while Running -> persisted in deferred_inbox (`deferred: true`).
      const apr1 = await httpJson<{ deferred: boolean; duplicate: boolean; state: { tag: string } }>(
        `${srv.url}/tasks/task-1/approve`,
        "POST",
        { approver: "alice", eventId: "ev-apr-1" },
      );
      assert.equal(apr1.status, 202);
      assert.equal(apr1.data.deferred, true);
      assert.equal(apr1.data.duplicate, false);
      assert.equal(apr1.data.state.tag, "Running");

      // Retrying the exact same HTTP request with the same eventId is deduplicated cleanly.
      const aprDup = await httpJson<{ accepted: boolean; duplicate: boolean; deferred: boolean }>(
        `${srv.url}/tasks/task-1/approve`,
        "POST",
        { approver: "alice", eventId: "ev-apr-1" },
      );
      assert.equal(aprDup.status, 202);
      assert.equal(aprDup.data.accepted, false);
      assert.equal(aprDup.data.duplicate, true);

      // Release the worker's `/run` reply -> Running -> WaitingApproval -> FIFO replay -> Completed.
      assert.equal(worker.releaseAll("child-1"), 1);

      const finalState = await waitFor("task-1 Completed", async () => {
        const res = await httpJson<{
          state: { tag: string; value?: { result: string; approver: string } };
          wake: { kind: string };
        }>(`${srv.url}/tasks/task-1`, "GET");
        return res.data.state.tag === "Completed" ? res.data : null;
      });

      assert.equal(finalState.state.value?.result, "artifact:child-1");
      assert.equal(finalState.state.value?.approver, "alice");
      assert.equal(finalState.wake.kind, "Blocked");
      assert.equal(worker.getStats().jobs["child-1"]?.runCount, 1);
    } finally {
      await srv.close();
      await worker.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("2. Mid-flight Cancel: transitions immediately to durable Draining, cancels worker, and fences late /run reply", async () => {
    const { dir, dbPath } = makeTmpDb("gamma-ex-cancel-");
    const worker = await startChildWorker();
    worker.setConfig({ holdRunReply: true });
    const srv = await startSchedulerServer({ dbPath, workerUrl: worker.url, bootId: "boot-cancel", quiet: true });

    try {
      await httpJson(`${srv.url}/tasks`, "POST", { taskId: "task-2", childId: "child-2" });
      await waitFor("worker runCount === 1", async () => worker.getStats().jobs["child-2"]?.runCount === 1);

      // Cancel while `/run` is still open over TCP -> synchronous durable transition to Draining.
      const cancelled = await httpJson<{ state: { tag: string } }>(`${srv.url}/tasks/task-2/cancel`, "POST", {
        eventId: "ev-cancel-2",
      });
      assert.equal(cancelled.status, 202);
      assert.equal(cancelled.data.state.tag, "Draining");

      // Background pump sends `/cancel` immediately (without blocking behind the parked `/run`),
      // worker flushes the stale `/run` reply alongside `drained`, and the runner lands in Cancelled.
      const done = await waitFor("task-2 Cancelled", async () => {
        const res = await httpJson<{ state: { tag: string }; wake: { kind: string } }>(
          `${srv.url}/tasks/task-2`,
          "GET",
        );
        return res.data.state.tag === "Cancelled" ? res.data : null;
      });

      assert.equal(done.wake.kind, "Blocked");
      const stats = worker.getStats().jobs["child-2"];
      assert.equal(stats?.runCount, 1);
      assert.equal(stats?.cancelCount, 1);
      assert.equal(stats?.status, "cancelled");
    } finally {
      await srv.close();
      await worker.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("3. Real OS SIGKILL (kill -9) mid-flight: restart reconciles via readonly probe_child with zero duplicate execution", async () => {
    const { dir, dbPath } = makeTmpDb("gamma-ex-sigkill-");
    const worker = await startChildWorker();
    worker.setConfig({ holdRunReply: true });

    let proc1: ChildProcess | null = null;
    let proc2: ChildProcess | null = null;

    try {
      // Boot #1: spawn real OS child process running `src/server.ts`.
      const boot1 = await spawnServerProcess({ dbPath, workerUrl: worker.url, bootId: "boot-1" });
      proc1 = boot1.proc;

      const created = await httpJson<{ state: { tag: string } }>(`${boot1.url}/tasks`, "POST", {
        taskId: "task-crash",
        childId: "child-crash",
      });
      assert.equal(created.status, 202);
      assert.equal(created.data.state.tag, "Running");

      // Wait until worker has ACTUALLY executed the side effect (`runCount === 1`),
      // while its HTTP response back to `boot-1` is still parked in flight!
      await waitFor("worker executed child-crash", async () => worker.getStats().jobs["child-crash"]?.runCount === 1);

      // Hard-kill `boot-1` with real OS `SIGKILL` (`kill -9`) before it can record the reply.
      boot1.proc.kill("SIGKILL");
      const exit1 = await waitForExit(boot1.proc);
      assert.equal(exit1.signal, "SIGKILL");
      proc1 = null;

      // Boot #2: start a brand-new OS process on the EXACT same SQLite database file.
      // No manual recovery endpoint is called: boot-2's wake()-driven pump automatically
      // detects boot-1's abandoned Dispatched claim -> UncertainCrash -> readonly probe_child
      // -> Found("artifact:child-crash") -> WaitingApproval.
      const boot2 = await spawnServerProcess({ dbPath, workerUrl: worker.url, bootId: "boot-2" });
      proc2 = boot2.proc;

      const recovered = await waitFor("task-crash reconciled to WaitingApproval", async () => {
        const res = await httpJson<{
          state: { tag: string; value?: { result: string } };
          wake: { kind: string; timerName?: string };
        }>(`${boot2.url}/tasks/task-crash`, "GET");
        return res.data.state.tag === "WaitingApproval" ? res.data : null;
      });

      assert.equal(recovered.state.value?.result, "artifact:child-crash");
      assert.equal(recovered.wake.kind, "DueAt");
      assert.equal(recovered.wake.timerName, "ApprovalExpired");

      // Critical distributed-systems assertion: ZERO duplicate execution across SIGKILL!
      const job = worker.getStats().jobs["child-crash"];
      assert.equal(job?.runCount, 1, "child job must NOT be re-executed after SIGKILL when worker already ran it");
      assert.ok((job?.probeCount ?? 0) >= 1, "boot-2 must reconcile via readonly probe_child");

      // Finish the workflow with a human approval over HTTP on boot-2.
      const approved = await httpJson<{
        state: { tag: string; value?: { result: string; approver: string } };
      }>(`${boot2.url}/tasks/task-crash/approve`, "POST", {
        approver: "miguel",
        eventId: "ev-apr-crash",
      });
      assert.equal(approved.status, 202);
      assert.equal(approved.data.state.tag, "Completed");
      assert.equal(approved.data.state.value?.result, "artifact:child-crash");
      assert.equal(approved.data.state.value?.approver, "miguel");
    } finally {
      if (proc1 && proc1.exitCode === null && proc1.signalCode === null) {
        proc1.kill("SIGKILL");
        await waitForExit(proc1);
      }
      if (proc2 && proc2.exitCode === null && proc2.signalCode === null) {
        proc2.kill("SIGTERM");
        await waitForExit(proc2);
      }
      await worker.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
