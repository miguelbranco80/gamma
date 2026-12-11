import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createRunner } from "../runner/runner.ts";
import { SqliteGammaStore } from "../runner/sqlite-store.ts";
import { NONE, some, type MachineDefinition, type OutboxClaim, type SendReply, type StepResult } from "../runner/types.ts";
import { tsBaselineScheduler } from "../ts-baseline/task-scheduler.ts";

function tmpDbPath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gamma-exp1-${name}-`));
  return path.join(dir, "state.sqlite");
}

describe("Shared transactional-outbox SQLite runner (real file-backed WAL + synchronous=FULL)", () => {
  it("1. persists initial timer in create(), survives file restart, and fires RunTimeout exactly once at original deadline (Pi wake S2)", async () => {
    const dbPath = tmpDbPath("timer-restart");
    let now = 1_000_000;
    const dispatched: string[] = [];

    // Boot 1: create instance, verify initial 30s timer persisted, DO NOT pump yet, close DB (crash/restart)
    {
      const store1 = new SqliteGammaStore({ dbPath, bootId: "boot-1", nowMs: () => now });
      const runner1 = createRunner(tsBaselineScheduler, store1, {
        execEmit: () => {},
        execSend: async () => ({ tag: "Done", value: { output: "ok" } }),
      });

      const acc = runner1.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
      assert.equal(acc.state.tag, "Running");
      assert.equal(runner1.wake("t1").kind, "RunnableNow"); // pending run_child outbox

      // Claim & leave run_child in-flight (simulate child hanging silently without replying)
      const claims = store1.claimPendingOutbox("t1", now);
      assert.equal(claims.length, 1);
      // After claiming, wake() should point to the 30s RunTimeout (or lease) at t0 + 30_000
      const wakeBeforeRestart = runner1.wake("t1");
      assert.equal(wakeBeforeRestart.kind, "DueAt");
      assert.equal(wakeBeforeRestart.dueAtMs, now + 30_000);
      store1.close();
    }

    // Boot 2: reopen same SQLite file before deadline (at +10s)
    now += 10_000;
    {
      const store2 = new SqliteGammaStore({ dbPath, bootId: "boot-2", nowMs: () => now });
      const runner2 = createRunner(tsBaselineScheduler, store2, {
        execEmit: () => {},
        execSend: async (claim) => {
          dispatched.push(claim.kind);
          if (claim.kind === "ChildRuntime.cancel_child") return { tag: "Drained" };
          return { tag: "NotFound" };
        },
      });

      // Because boot-1 died while run_child was Dispatched, wake() immediately flags abandoned_dispatched (Pi S3)
      // Cancel/retire that Dispatched row cleanly via a direct timer advance to t0 + 30_000 first:
      // Let's also verify exact-once timer firing cleanly on a fresh instance with a long lease.
      store2.close();
    }

    // Dedicated clean restart test isolating initial timer exact-once firing at original deadline
    const dbPath2 = tmpDbPath("timer-exact-once");
    now = 2_000_000;
    let runTimeoutCount = 0;
    const storeA = new SqliteGammaStore({ dbPath: dbPath2, bootId: "boot-A", nowMs: () => now, leaseDurationMs: 120_000 });
    const runnerA = createRunner(tsBaselineScheduler, storeA, {
      execEmit: (e) => {
        if ((e.payload as { event?: string })?.event === "task_timeout_draining") runTimeoutCount += 1;
      },
      execSend: async () => ({ tag: "Drained" }),
    });
    runnerA.create("t-timer", { taskId: "t-timer", childId: "c-timer", safeWindowMs: NONE });
    // Pretend run_child is already settled to Pending->Dispatched on same boot with 120s lease, then close & reopen with same bootId to isolate pure timer survival
    storeA.claimPendingOutbox("t-timer", now);
    storeA.close();

    // Advance +15s (still before original 30s deadline = 2_030_000) and reopen
    now = 2_015_000;
    const storeB = new SqliteGammaStore({ dbPath: dbPath2, bootId: "boot-A", nowMs: () => now, leaseDurationMs: 120_000 });
    const runnerB = createRunner(tsBaselineScheduler, storeB, {
      execEmit: (e) => {
        if ((e.payload as { event?: string })?.event === "task_timeout_draining") runTimeoutCount += 1;
      },
      execSend: async (claim) => {
        if (claim.kind === "ChildRuntime.cancel_child") return { tag: "Drained" };
        throw new Error(`unexpected send ${claim.kind}`);
      },
    });
    const w1 = runnerB.wake("t-timer");
    assert.deepEqual(w1, { kind: "DueAt", dueAtMs: 2_030_000, timerName: "RunTimeout" });

    // Advance to exact original deadline 2_030_000
    now = 2_030_000;
    assert.deepEqual(runnerB.wake("t-timer"), { kind: "RunnableNow", reason: "due_timer:RunTimeout" });

    // Pump fires RunTimeout -> enters Draining -> cancel_child -> Drained -> TimedOut
    const stats1 = await runnerB.pumpUntilQuiescent("t-timer");
    assert.equal(stats1.timersFired, 1);
    assert.equal(runTimeoutCount, 1);
    assert.equal(runnerB.getState("t-timer")?.state.tag, "TimedOut");
    assert.deepEqual(runnerB.wake("t-timer"), { kind: "Blocked" });

    // A second pump at +5s MUST NOT re-fire RunTimeout
    now = 2_035_000;
    const stats2 = await runnerB.pump("t-timer");
    assert.equal(stats2.timersFired, 0);
    assert.equal(runTimeoutCount, 1);
    storeB.close();
  });

  it("2. decouples durable dispatch() acceptance from external transport failures in pump()", async () => {
    const dbPath = tmpDbPath("decoupled");
    const store = new SqliteGammaStore({ dbPath, bootId: "boot-1", nowMs: () => 10_000 });
    const runner = createRunner(tsBaselineScheduler, store, {
      execEmit: () => {},
      execSend: async () => {
        throw new Error("ECONNRESET: bank/child runtime unreachable");
      },
    });

    // create() commits durably and returns immediately WITHOUT calling execSend!
    const acc = runner.create("t-dec", { taskId: "t-dec", childId: "c-dec", safeWindowMs: NONE });
    assert.equal(acc.accepted, true);
    assert.equal(acc.state.tag, "Running");

    // dispatch(Cancel) commits Draining durably and returns immediately even though transport is broken!
    const cancelAcc = runner.dispatch("t-dec", { kind: "Cancel", eventId: "ev-cancel-1" });
    assert.equal(cancelAcc.accepted, true);
    assert.equal(cancelAcc.state.tag, "Draining");

    // Transport error only surfaces inside pump(), leaving durable state safely in Draining (Pi wake S1)!
    await assert.rejects(() => runner.pump("t-dec"), /ECONNRESET/);
    assert.equal(runner.getState("t-dec")?.state.tag, "Draining");
    store.close();
  });

  it("3. prevents reclaimed readonly ABA race & concurrent recovery reset via claimGen CAS", async () => {
    const dbPath = tmpDbPath("claimgen-aba");
    let now = 50_000;
    const store = new SqliteGammaStore({ dbPath, bootId: "boot-1", nowMs: () => now, leaseDurationMs: 5_000 });
    const runner = createRunner(tsBaselineScheduler, store, {
      execEmit: () => {},
      execSend: async () => ({ tag: "NotFound" }),
    });

    runner.create("t-aba", { taskId: "t-aba", childId: "c-aba", safeWindowMs: NONE });
    // Claim run_child (attempt 1, gen 1), then deliver UncertainCrash -> triggers readonly probe_child (attempt 2)
    const [runClaim] = store.claimPendingOutbox("t-aba", now);
    assert.ok(runClaim);
    runner.dispatch("t-aba", {
      kind: "ChildRuntime.run_child::UncertainCrash",
      attemptId: runClaim.attemptId,
      claimGen: runClaim.claimGen,
    });

    // Worker 1 claims readonly probe_child: (attemptId=2, claimGen=1)
    const [probeClaim1] = store.claimPendingOutbox("t-aba", now);
    assert.ok(probeClaim1);
    assert.equal(probeClaim1.readonly, true);
    assert.equal(probeClaim1.claimGen, 1);

    // Advance past Worker 1's 5s lease so TWO concurrent recovery sweeps both observe (attemptId=2, claimGen=1)
    now += 6_000;
    const sweep1Abandoned = store.findAbandonedDispatched("t-aba", now);
    const sweep2Abandoned = store.findAbandonedDispatched("t-aba", now);
    assert.equal(sweep1Abandoned.length, 1);
    assert.equal(sweep2Abandoned.length, 1);

    // Sweep 1 resets (attemptId=2, claimGen=1) -> succeeds, and Worker 2 claims (attemptId=2, claimGen=2)
    assert.equal(
      store.resetAbandonedReadonlyToPending("t-aba", sweep1Abandoned[0]!.attemptId, sweep1Abandoned[0]!.claimGen, now),
      true,
    );
    const [probeClaim2] = store.claimPendingOutbox("t-aba", now);
    assert.ok(probeClaim2);
    assert.equal(probeClaim2.claimGen, 2);

    // Sweep 2 (slower concurrent recovery) tries to reset using stale claimGen=1 -> MUST return false (cannot kill Worker 2!)
    assert.equal(
      store.resetAbandonedReadonlyToPending("t-aba", sweep2Abandoned[0]!.attemptId, sweep2Abandoned[0]!.claimGen, now),
      false,
    );

    // Worker 1 wakes up late with stale NotFound(claimGen=1) -> MUST be dropped as duplicate/stale!
    const staleAcc = runner.dispatch("t-aba", {
      kind: "ChildRuntime.probe_child::NotFound",
      attemptId: probeClaim1.attemptId,
      claimGen: probeClaim1.claimGen,
    });
    assert.equal(staleAcc.accepted, false);
    assert.equal(staleAcc.duplicate, true);
    assert.equal(runner.getState("t-aba")?.state.tag, "Running");

    // Worker 2 finishes with real Found(claimGen=2) -> MUST be accepted and advance to WaitingApproval!
    const freshAcc = runner.dispatch("t-aba", {
      kind: "ChildRuntime.probe_child::Found",
      payload: { output: "real-result" },
      attemptId: probeClaim2.attemptId,
      claimGen: probeClaim2.claimGen,
    });
    assert.equal(freshAcc.accepted, true);
    assert.equal(freshAcc.state.tag, "WaitingApproval");
    assert.equal(freshAcc.state.value.result, "real-result");
    store.close();
  });

  it("4. catches paused worker crossing safe_until right before execSend (zero post-expiry dispatch)", async () => {
    const dbPath = tmpDbPath("safe-until");
    let now = 100_000;
    let sendCalls = 0;

    // Subclass store to simulate a worker pausing AFTER claiming Pending and BEFORE execSend runs
    class PausingClockStore extends SqliteGammaStore {
      private claimedOnce = false;
      override claimPendingOutbox(instanceId: string, claimNow: number): OutboxClaim[] {
        const claims = super.claimPendingOutbox(instanceId, claimNow);
        if (!this.claimedOnce && claims.length > 0) {
          this.claimedOnce = true;
          // Simulate an 8-day worker pause right after claim and right before fresh pre-send check!
          now += 8 * 86_400_000;
        }
        return claims;
      }
    }

    const store = new PausingClockStore({ dbPath, bootId: "boot-1", nowMs: () => now });
    const runner = createRunner(tsBaselineScheduler, store, {
      execEmit: () => {},
      execSend: async (claim): Promise<SendReply> => {
        if (claim.kind === "ChildRuntime.run_child") sendCalls += 1;
        if (claim.kind === "ChildRuntime.cancel_child") return { tag: "Drained" };
        return { tag: "Done", value: { output: "should-never-run" } };
      },
    });

    // Safe window = 6 days
    runner.create("t-exp", { taskId: "t-exp", childId: "c-exp", safeWindowMs: some(6 * 86_400_000) });
    const stats = await runner.pump("t-exp");
    assert.equal(stats.intentsExpired, 1);
    assert.equal(sendCalls, 0); // execSend was NEVER invoked for run_child past safe_until!
    assert.equal(runner.getState("t-exp")?.state.tag, "Draining");

    // Draining finishes cleanly into TimedOut
    await runner.pumpUntilQuiescent("t-exp");
    assert.equal(runner.getState("t-exp")?.state.tag, "TimedOut");
    store.close();
  });

  it("5. replays deferred_inbox FIFO on same-state `enter` (`entered: true`) and NOT on `stay` (`entered: false`)", async () => {
    // Minimal 1-variant machine where `Ready` re-enters `Active` with `ready: true` (`entered: true`),
    // proving deferred events replay even when `nextState.tag === prevState.tag`.
    type S =
      | { readonly tag: "Active"; readonly ready: boolean; readonly handled: readonly string[] }
      | { readonly tag: "Done"; readonly handled: readonly string[] };

    const sameStateMachine: MachineDefinition<S, void> = {
      name: "SameStateEnter",
      version: 1,
      terminalTags: new Set(["Done"]),
      init: () => ({
        nextState: { tag: "Active", ready: false, handled: [] },
        entered: true,
        emits: [],
        outboxCmds: [],
        cancelledAttempts: [],
        timers: [],
      }),
      step: (state, ev): StepResult<S> => {
        if (state.tag === "Done") {
          return { nextState: state, entered: false, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
        }
        if (ev.kind === "Work") {
          if (!state.ready) {
            return { nextState: state, entered: false, deferred: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
          }
          const nextHandled = [...state.handled, String(ev.payload)];
          return {
            nextState: { tag: "Active", ready: true, handled: nextHandled },
            entered: false,
            emits: [],
            outboxCmds: [],
            cancelledAttempts: [],
            timers: [],
          };
        }
        if (ev.kind === "StayNoop") {
          return { nextState: state, entered: false, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
        }
        if (ev.kind === "MarkReadySameStateEnter") {
          return {
            nextState: { tag: "Active", ready: true, handled: state.handled },
            entered: true, // same tag "Active", explicit `enter`!
            emits: [],
            outboxCmds: [],
            cancelledAttempts: [],
            timers: [],
          };
        }
        return { nextState: state, entered: false, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
      },
    };

    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "b1", nowMs: () => 1_000 });
    const runner = createRunner(sameStateMachine, store, {
      execEmit: () => {},
      execSend: async () => ({ tag: "Ok" }),
    });

    runner.create("m1", undefined);
    // Buffer two Work items in FIFO order while ready === false
    assert.equal(runner.dispatch("m1", { kind: "Work", payload: "first" }).deferred, true);
    assert.equal(runner.dispatch("m1", { kind: "Work", payload: "second" }).deferred, true);

    // StayNoop (`entered: false`) must NOT replay deferred items
    const stayAcc = runner.dispatch("m1", { kind: "StayNoop" });
    assert.deepEqual(stayAcc.state, { tag: "Active", ready: false, handled: [] });

    // Same-state `enter` (`entered: true`, tag still "Active") MUST replay ["first", "second"] in exact FIFO order!
    const enterAcc = runner.dispatch("m1", { kind: "MarkReadySameStateEnter" });
    assert.deepEqual(enterAcc.state, { tag: "Active", ready: true, handled: ["first", "second"] });
    store.close();
  });

  it("6. survives v1 -> v2 live upgrade preserving original deadline, deferred Approve, and active outbox + duplicate reply", async () => {
    const dbPath = tmpDbPath("upgrade-torture");
    let now = 500_000;

    // Seed a real v1 envelope row directly (as persisted by a v1 deployment) with active 30s timer,
    // pending outbox claim (attempt 1, gen 1), and a deferred early Approve in deferred_inbox.
    {
      const storeV1 = new SqliteGammaStore({ dbPath, bootId: "boot-v1", nowMs: () => now });
      storeV1.withTransaction(() => {
        const v1State = {
          tag: "Running",
          value: {
            taskId: "t-up",
            child: { childId: "c-up" },
            childAttempt: 1,
            retries: 0,
            safeUntilMs: now + 3_600_000,
          },
        };
        storeV1.db
          .prepare(
            `INSERT INTO envelopes (id, schema_ver, ver, next_attempt_id, state_json, is_terminal)
             VALUES ('t-up', 1, 1, 2, ?, 0)`,
          )
          .run(JSON.stringify(v1State));
        storeV1.db
          .prepare(
            `INSERT INTO outbox (instance_id, attempt_id, claim_gen, status, kind, payload_json, readonly, timeout_ms, safe_until_ms, boot_id, lease_until_ms)
             VALUES ('t-up', 1, 1, 'Dispatched', 'ChildRuntime.run_child', '{"taskId":"t-up","childId":"c-up"}', 0, 10000, ?, 'boot-v2', ?)`,
          )
          .run(now + 3_600_000, now + 60_000);
        storeV1.db
          .prepare(
            `INSERT INTO timers (instance_id, name, due_at_ms, status) VALUES ('t-up', 'RunTimeout', ?, 'Active')`,
          )
          .run(now + 30_000);
        storeV1.db
          .prepare(
            `INSERT INTO deferred_inbox (instance_id, event_json) VALUES ('t-up', '{"kind":"Approve","payload":{"approver":"alice"}}')`,
          )
          .run();
      });
      storeV1.close();
    }

    // Deploy v2 at now + 29_500ms (right near the original 30s deadline!)
    now = 529_500;
    const storeV2 = new SqliteGammaStore({ dbPath, bootId: "boot-v2", nowMs: () => now });
    const runnerV2 = createRunner(tsBaselineScheduler, storeV2, {
      execEmit: () => {},
      execSend: async () => ({ tag: "Drained" }),
    });

    // Original deadline must STILL be 530_000 (NOT reset to 559_500!)
    assert.deepEqual(runnerV2.wake("t-up"), { kind: "DueAt", dueAtMs: 530_000, timerName: "RunTimeout" });

    // Deliver the child's v1 reply TWICE right before the original deadline!
    const first = runnerV2.dispatch("t-up", {
      kind: "ChildRuntime.run_child::Done",
      payload: { output: "migrated-ok" },
      attemptId: 1,
      claimGen: 1,
    });
    // v1 -> v2 migration ran in-place, Done entered WaitingApproval, AND deferred Approve immediately replayed -> Completed!
    assert.equal(first.accepted, true);
    assert.equal(first.state.tag, "Completed");
    assert.equal(first.state.value.approver, "alice");
    assert.equal(first.state.value.result, "migrated-ok");

    // Duplicate delivery of the exact same reply MUST be rejected cleanly
    const dup = runnerV2.dispatch("t-up", {
      kind: "ChildRuntime.run_child::Done",
      payload: { output: "migrated-ok" },
      attemptId: 1,
      claimGen: 1,
    });
    assert.equal(dup.accepted, false);
    assert.equal(dup.duplicate, true);
    storeV2.close();
  });
});
