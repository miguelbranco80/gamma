// Runtime Trace Validation (B_impl <= B_spec):
// Records REAL committed transitions from the `node:sqlite` runner executing `gammaGeneratedScheduler`,
// then replays each recorded SQLite trace against the generated `TaskScheduler.tla` spec inside TLC.
// Compare the observed fields of this run. Unrecorded data and other
// executions are outside the claim.

import assert from "node:assert/strict";
import { pastCutoff } from "../../tlc.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTlc, tlcSummary } from "@gamma/cli/tlc.mjs";
import { describe, it } from "node:test";
import {
  createRunner,
  NONE,
  some,
  SqliteGammaStore,
  type OutboxClaim,
  type SendReply,
  type TraceStep,
} from "@gamma/runtime";
import { taskSchedulerMachine } from "../src/generated/task-scheduler.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "../..");
const TLA_DIR = path.join(ROOT, "src/generated/tla");
const TLC_JAR = process.env.TLC_JAR ?? path.join(REPO_ROOT, "tools/tla2tools.jar");

interface TlaTraceEntry {
  readonly ev: string;
  readonly state: string;
  readonly outbox: string;
  readonly slotTarget: string;
}

function normalizeTrace(raw: readonly TraceStep[]): TlaTraceEntry[] {
  const out: TlaTraceEntry[] = [];
  let crossedSafe = false;

  for (let i = 0; i < raw.length; i++) {
    const s = raw[i]!;
    if (i === 0) {
      out.push({ ev: "Init", state: s.stateTag, outbox: s.activeOutboxKind, slotTarget: s.slotTarget });
      continue;
    }
    // If real wall-clock crossed `safe_until` before this step (e.g., Expired or post-safe probe),
    // insert the environment step `@clock_past_safe` before the transition!
    const needsClockAdvance = !crossedSafe && pastCutoff(raw[i - 1]!, s, "safeUntilMs");
    if (needsClockAdvance) {
      const prev = out[out.length - 1]!;
      out.push({
        ev: "@clock_past_safe",
        state: prev.state,
        outbox: prev.outbox,
        slotTarget: prev.slotTarget,
      });
      crossedSafe = true;
    }
    out.push({
      ev: s.eventKind,
      state: s.stateTag,
      outbox: s.activeOutboxKind,
      slotTarget: s.slotTarget,
    });
  }
  return out;
}

function validateTraceInTlc(label: string, rawTrace: readonly TraceStep[]): { ok: boolean; output: string } {
  assert.ok(fs.existsSync(TLC_JAR), `tla2tools.jar not found at ${TLC_JAR}`);
  const entries = normalizeTrace(rawTrace);
  assert.ok(entries.length >= 2, `trace ${label} must have at least 2 states`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-trace-"));
  try {
    return replayInTlc(entries, workDir);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function replayInTlc(entries: TlaTraceEntry[], workDir: string) {
  fs.copyFileSync(path.join(TLA_DIR, "TaskScheduler.tla"), path.join(workDir, "TaskScheduler.tla"));

  const tlaRecords = entries
    .map(
      (e) =>
        `  [ev |-> "${e.ev}", state |-> "${e.state}", outbox |-> "${e.outbox}", slot_target |-> "${e.slotTarget}"]`,
    )
    .join(",\n");

  const traceTla = `---- MODULE TaskSchedulerTrace ----
EXTENDS TaskScheduler, Naturals, Sequences

VARIABLE idx

Trace == <<
${tlaRecords}
>>

TraceInit ==
  /\\ idx = 1
  /\\ Init
  /\\ state = Trace[1].state
  /\\ outbox = Trace[1].outbox
  /\\ slot_target = Trace[1].slot_target

TraceNext ==
  \\/ /\\ idx < Len(Trace)
     /\\ StepForEvent(Trace[idx + 1].ev)
     /\\ state' = Trace[idx + 1].state
     /\\ outbox' = Trace[idx + 1].outbox
     /\\ slot_target' = Trace[idx + 1].slot_target
     /\\ idx' = idx + 1
  \\/ /\\ idx = Len(Trace)
     /\\ UNCHANGED <<vars, idx>>

TraceSpec == TraceInit /\\ [][TraceNext]_<<vars, idx>>
====
`;

  const traceCfg = `SPECIFICATION TraceSpec
CHECK_DEADLOCK TRUE
INVARIANT TypeOK
INVARIANT Inv_no_terminal_with_live_child
INVARIANT Inv_completed_requires_approval
`;

  fs.writeFileSync(path.join(workDir, "TaskSchedulerTrace.tla"), traceTla, "utf8");
  fs.writeFileSync(path.join(workDir, "TaskSchedulerTrace.cfg"), traceCfg, "utf8");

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
      path.join(workDir, "TaskSchedulerTrace.cfg"),
      path.join(workDir, "TaskSchedulerTrace.tla"),
    ],
    { encoding: "utf8", cwd: workDir },
  );

  const output = `${res.stdout}${res.stderr}`;
  return { ok: tlcSummary(output, res.status).success, output };
}

describe("Runtime trace validation (B_impl <= B_spec): real SQLite runs verified against generated TaskScheduler.tla", () => {
  it("validates 6 real SQLite scenarios against TaskScheduler.tla in TLC", async () => {
    const scenarios: Array<{
      name: string;
      run: (ctx: {
        advance: (ms: number) => void;
        runner: ReturnType<typeof createRunner<any, any, any, any>>;
        setSend: (fn: (c: OutboxClaim) => Promise<SendReply>) => void;
      }) => Promise<void>;
    }> = [
      {
        name: "happy-path-deferred-approve",
        run: async ({ runner, setSend }) => {
          setSend(async () => ({ tag: "Done", value: "ok" }));
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
          runner.dispatch("t1", { kind: "Approve", payload: "alice", eventId: "ev-1" });
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "Completed");
        },
      },
      {
        name: "cancel-draining-cancelled",
        run: async ({ runner, setSend }) => {
          setSend(async (c) => (c.kind === "ChildRuntime.cancel_child" ? { tag: "Drained" } : { tag: "TimedOut" }));
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
          runner.dispatch("t1", { kind: "Cancel", eventId: "ev-c" });
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "Cancelled");
        },
      },
      {
        name: "uncertain-crash-probe-found-approval-expired",
        run: async ({ runner, advance, setSend }) => {
          setSend(async (c) => {
            if (c.kind === "ChildRuntime.run_child") return { tag: "UncertainCrash" };
            if (c.kind === "ChildRuntime.probe_child") return { tag: "Found", value: "reconciled" };
            return { tag: "Drained" };
          });
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "WaitingApproval");
          advance(60_000);
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "TimedOut");
        },
      },
      {
        name: "ping-retry-run-timeout-drain",
        run: async ({ runner, advance, setSend }) => {
          setSend(async (c) => (c.kind === "ChildRuntime.cancel_child" ? { tag: "Drained" } : { tag: "TimedOut" }));
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
          advance(10_000);
          runner.dispatch("t1", { kind: "Ping" });
          runner.dispatch("t1", { kind: "RetryChild" });
          advance(30_000);
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "TimedOut");
        },
      },
      {
        name: "manual-retry-at-cutoff",
        run: async ({ runner, advance, setSend }) => {
          setSend(async c => {
            assert.equal(c.kind, "ChildRuntime.cancel_child");
            return { tag: "Drained" };
          });
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: some(60_000) });
          for (const ms of [20_000, 20_000, 19_999]) {
            advance(ms);
            assert.equal(runner.dispatch("t1", { kind: "RetryChild" }).state.tag, "Running");
          }
          advance(1);
          assert.equal(runner.dispatch("t1", { kind: "RetryChild" }).state.tag, "Draining");
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "TimedOut");
        },
      },
      {
        name: "safe-until-expiry-draining",
        run: async ({ runner, advance, setSend }) => {
          setSend(async (c) => (c.kind === "ChildRuntime.cancel_child" ? { tag: "Drained" } : { tag: "Done", value: "x" }));
          runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: some(60_000) });
          advance(70_000);
          await runner.pumpUntilQuiescent("t1");
          assert.equal(runner.getState("t1")?.state.tag, "TimedOut");
        },
      },
    ];

    for (const sc of scenarios) {
      let now = 1_000_000;
      const trace: TraceStep[] = [];
      let sendFn: (c: OutboxClaim) => Promise<SendReply> = async () => ({ tag: "Done", value: "ok" });
      const store = new SqliteGammaStore({
        dbPath: ":memory:",
        bootId: "boot-1",
        nowMs: () => now,
        onTrace: (step) => trace.push(step),
      });
      const runner = createRunner(taskSchedulerMachine, store, {
        execEmit: () => {},
        execSend: (c) => sendFn(c),
      });

      await sc.run({
        advance: (ms) => {
          now += ms;
        },
        runner,
        setSend: (fn) => {
          sendFn = fn;
        },
      });
      store.close();

      if (sc.name === "manual-retry-at-cutoff") {
        const index = trace.findIndex(s => s.stateTag === "Draining");
        assert.equal(trace[index]!.nowMs, 1_060_000);
        assert.equal(trace[index]!.pastSafeUntil, false); // no deadline in Draining
        const early = trace.map((s, i) => i === index ? { ...s, nowMs: 1_059_999 } : s);
        const tampered = validateTraceInTlc("manual-retry-early", early);
        assert.equal(tampered.ok, false);
        assert.match(tampered.output, /Deadlock reached/);
      }
      const res = validateTraceInTlc(sc.name, trace);
      assert.equal(res.ok, true, `Trace validation failed for scenario "${sc.name}":\n${res.output}`);
    }
  });

  it("replays a genuine ignored Ping and rejects the identical snapshot with an invented event", () => {
    const trace: TraceStep[] = [];
    const store = new SqliteGammaStore({
      dbPath: ":memory:", bootId: "ignore", nowMs: () => 100, onTrace: s => trace.push(s),
    });
    try {
      const runner = createRunner(taskSchedulerMachine, store, {
        execEmit: () => {}, execSend: async () => ({ tag: "Drained" }),
      });
      runner.create("p", { taskId: "p", childId: "c", safeWindowMs: NONE });
      runner.dispatch("p", { kind: "Cancel" });
      runner.dispatch("p", { kind: "Ping" });
    } finally { store.close(); }
    assert.equal(trace.at(-1)!.stateTag, "Draining");
    assert.equal(trace.at(-1)!.eventKind, "Ping");
    const fake = trace.map(s => s.eventKind === "Ping" ? { ...s, eventKind: "Pong" } : s);
    const actual = validateTraceInTlc("ignored-ping", trace);
    const invented = validateTraceInTlc("unknown-pong", fake);
    assert.deepEqual({ Ping: actual.ok, Pong: invented.ok }, { Ping: true, Pong: false });
    assert.match(invented.output, /Deadlock reached/);
  });

  it("Trace-validation Mutant TV1: broken SQLite/adapter transition (skipping Draining on Cancel) is REJECTED by TLC", () => {
    // Fabricate a divergent runtime trace where Cancel jumped straight to Cancelled instead of Draining:
    const badTrace: TraceStep[] = [
      {
        phase: "Init",
        eventKind: "Init",
        stateTag: "Running",
        deferred: false,
        activeOutboxKind: "ChildRuntime.run_child",
        slotTarget: "NONE",
        pastSafeUntil: false,
      },
      {
        phase: "Step",
        eventKind: "Cancel",
        stateTag: "Cancelled", // DIVERGENCE: TaskScheduler.tla requires Draining!
        deferred: false,
        activeOutboxKind: "NONE",
        slotTarget: "NONE",
        pastSafeUntil: false,
      },
    ];

    const res = validateTraceInTlc("mutant-tv1-skip-draining", badTrace);
    assert.equal(res.ok, false, "Expected TLC trace validation to reject illegal Cancel -> Cancelled step!");
    assert.match(res.output, /Deadlock reached/);
  });

  it("Trace-validation Mutant TV2: real SqliteGammaStore mutant dropping outbox insert on Cancel is REJECTED by TLC", () => {
    class M_DropOutboxOnCancel extends SqliteGammaStore {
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
    const store = new M_DropOutboxOnCancel({
      dbPath: ":memory:",
      bootId: "boot-1",
      nowMs: () => 1_000_000,
      onTrace: (s) => trace.push(s),
    });
    const runner = createRunner(taskSchedulerMachine, store, {
      execEmit: () => {},
      execSend: async () => ({ tag: "Drained" }),
    });
    runner.create("t-bad", { taskId: "t-bad", childId: "c1", safeWindowMs: NONE });
    runner.dispatch("t-bad", { kind: "Cancel" });
    store.close();

    // Real SQLite entered Draining with outbox = "NONE" instead of "ChildRuntime.cancel_child" -> TLC rejects it!
    const res = validateTraceInTlc("mutant-tv2-real-sqlite-drop-outbox", trace);
    assert.equal(res.ok, false, "Expected TLC trace validation to catch real SQLite adapter outbox drop!");
    assert.match(res.output, /Deadlock reached/);
  });
});
