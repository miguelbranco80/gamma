import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gammaGeneratedScheduler } from "../gamma-bet1-flat/generated/task-scheduler.ts";
import { createRunner } from "../runner/runner.ts";
import { SqliteGammaStore } from "../runner/sqlite-store.ts";
import { NONE, some, type MachineDefinition, type OutboxClaim, type SendReply, type StateTag } from "../runner/types.ts";
import { tsBaselineScheduler, type SchedulerInitArgs } from "../ts-baseline/task-scheduler.ts";
import { assertExactTraceParity, verifySafetyInvariants, type ObservedStep } from "./oracle.ts";

async function runScenario<S extends StateTag>(
  machine: MachineDefinition<S, SchedulerInitArgs, any>,
  scenarioFn: (ctx: {
    advance: (ms: number) => void;
    runner: ReturnType<typeof createRunner<S, SchedulerInitArgs, any>>;
    record: (action: string) => void;
    setSendHandler: (fn: (c: OutboxClaim) => Promise<SendReply>) => void;
    oracleTrace: Array<{ eventKind: string; stateTag: string; childSettledByEvent: boolean; approved: boolean }>;
  }) => Promise<void>,
): Promise<ObservedStep[]> {
  let now = 1_000_000;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot-1", nowMs: () => now });
  let sendHandler: (c: OutboxClaim) => Promise<SendReply> = async () => ({ tag: "Done", value: { output: "ok" } });
  let stepEmits: string[] = [];
  let stepSends: string[] = [];
  const observed: ObservedStep[] = [];
  const oracleTrace: Array<{ eventKind: string; stateTag: string; childSettledByEvent: boolean; approved: boolean }> = [];

  const runner = createRunner(machine, store, {
    execEmit: (e) => {
      stepEmits.push(`${e.kind}:${JSON.stringify(e.payload)}`);
    },
    execSend: async (claim) => {
      stepSends.push(`${claim.kind}#${claim.attemptId}@g${claim.claimGen}`);
      return sendHandler(claim);
    },
  });

  await scenarioFn({
    advance: (ms) => {
      now += ms;
    },
    runner,
    setSendHandler: (fn) => {
      sendHandler = fn;
    },
    oracleTrace,
    record: (action) => {
      const cur = runner.getState("t1");
      observed.push({
        action,
        stateTag: cur?.state.tag ?? "NONE",
        wakeKind: runner.wake("t1").kind,
        sendsIssued: [...stepSends],
        emits: [...stepEmits],
      });
      stepEmits = [];
      stepSends = [];
    },
  });

  verifySafetyInvariants(oracleTrace);
  store.close();
  return observed;
}

describe("Behavioral parity: ts-baseline vs gamma-bet1-flat on shared SQLite runner", () => {
  it("matches identically on happy path with early deferred Approve", async () => {
    const run = (m: any) =>
      runScenario(m, async ({ runner, record, setSendHandler, oracleTrace }) => {
        setSendHandler(async () => ({ tag: "Done", value: { output: "child-ok" } }));
        const c = runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
        oracleTrace.push({ eventKind: "Init", stateTag: c.state.tag, childSettledByEvent: false, approved: false });
        record("create");

        // Early Approve arrives during Running -> buffered in deferred_inbox
        const d = runner.dispatch("t1", { kind: "Approve", payload: { approver: "alice" }, eventId: "ev-1" });
        assert.equal(d.deferred, true);
        oracleTrace.push({ eventKind: "Approve", stateTag: d.state.tag, childSettledByEvent: false, approved: true });
        record("early-approve");

        // Pump executes run_child -> Done -> WaitingApproval -> immediately replays deferred Approve -> Completed!
        await runner.pumpUntilQuiescent("t1");
        const finalTag = runner.getState("t1")!.state.tag;
        oracleTrace.push({ eventKind: "ChildRuntime.run_child::Done", stateTag: finalTag, childSettledByEvent: true, approved: true });
        assert.equal(finalTag, "Completed");
        record("pump-done");
      });

    assertExactTraceParity("happy-path-early-approve", await run(tsBaselineScheduler), await run(gammaGeneratedScheduler));
  });

  it("matches identically on Cancel -> durable Draining -> Drained -> Cancelled", async () => {
    const run = (m: any) =>
      runScenario(m, async ({ runner, record, setSendHandler, oracleTrace }) => {
        setSendHandler(async (claim) => {
          if (claim.kind === "ChildRuntime.cancel_child") return { tag: "Drained" };
          return { tag: "Done", value: { output: "late" } };
        });
        const c = runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
        oracleTrace.push({ eventKind: "Init", stateTag: c.state.tag, childSettledByEvent: false, approved: false });
        record("create");

        const canc = runner.dispatch("t1", { kind: "Cancel", eventId: "ev-cancel" });
        assert.equal(canc.state.tag, "Draining");
        oracleTrace.push({ eventKind: "Cancel", stateTag: canc.state.tag, childSettledByEvent: false, approved: false });
        record("cancel");

        await runner.pumpUntilQuiescent("t1");
        const finalTag = runner.getState("t1")!.state.tag;
        assert.equal(finalTag, "Cancelled");
        oracleTrace.push({ eventKind: "ChildRuntime.cancel_child::Drained", stateTag: finalTag, childSettledByEvent: true, approved: false });
        record("drained");
      });

    assertExactTraceParity("cancel-draining", await run(tsBaselineScheduler), await run(gammaGeneratedScheduler));
  });

  it("matches identically on UncertainCrash -> readonly probe_child::Found reconciliation -> ApprovalExpired", async () => {
    const run = (m: any) =>
      runScenario(m, async ({ runner, advance, record, setSendHandler, oracleTrace }) => {
        setSendHandler(async (claim) => {
          if (claim.kind === "ChildRuntime.run_child") return { tag: "UncertainCrash" };
          if (claim.kind === "ChildRuntime.probe_child") return { tag: "Found", value: { output: "recovered" } };
          return { tag: "Drained" };
        });
        runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: some(3_600_000) });
        record("create");

        await runner.pumpUntilQuiescent("t1");
        assert.equal(runner.getState("t1")!.state.tag, "WaitingApproval");
        oracleTrace.push({ eventKind: "ChildRuntime.probe_child::Found", stateTag: "WaitingApproval", childSettledByEvent: true, approved: false });
        record("reconciled");

        advance(60_000);
        await runner.pumpUntilQuiescent("t1");
        assert.equal(runner.getState("t1")!.state.tag, "TimedOut");
        oracleTrace.push({ eventKind: "ApprovalExpired", stateTag: "TimedOut", childSettledByEvent: true, approved: false });
        record("approval-expired");
      });

    assertExactTraceParity("uncertain-reconcile-expire", await run(tsBaselineScheduler), await run(gammaGeneratedScheduler));
  });

  it("matches identically on Ping (stay) + RetryChild (same-state enter) + RunTimeout drain", async () => {
    const run = (m: any) =>
      runScenario(m, async ({ runner, advance, record, setSendHandler, oracleTrace }) => {
        setSendHandler(async (claim) => {
          if (claim.kind === "ChildRuntime.cancel_child") return { tag: "Drained" };
          return { tag: "TimedOut" };
        });
        runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: some(3_600_000) });
        record("create");

        advance(10_000);
        runner.dispatch("t1", { kind: "Ping" });
        record("ping-stay");

        runner.dispatch("t1", { kind: "RetryChild" });
        record("retry-same-state-enter");

        // Advance 30s from RetryChild -> RunTimeout fires -> Draining -> TimedOut
        advance(30_000);
        await runner.pumpUntilQuiescent("t1");
        assert.equal(runner.getState("t1")!.state.tag, "TimedOut");
        oracleTrace.push({ eventKind: "ChildRuntime.cancel_child::Drained", stateTag: "TimedOut", childSettledByEvent: true, approved: false });
        record("timeout-drained");
      });

    assertExactTraceParity("ping-retry-timeout", await run(tsBaselineScheduler), await run(gammaGeneratedScheduler));
  });
});
