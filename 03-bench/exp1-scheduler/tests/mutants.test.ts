import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createRunner } from "../runner/runner.ts";
import { SqliteGammaStore } from "../runner/sqlite-store.ts";
import { NONE, some, type AttemptId, type ClaimGen, type MachineDefinition, type Option, type StateTag, type StepResult } from "../runner/types.ts";
import { tsBaselineScheduler } from "../ts-baseline/task-scheduler.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const GAMMA_BIN = path.join(ROOT, "gamma-bet1-flat/target/release/gamma-bet1");
const GAMMA_SRC = path.join(ROOT, "gamma-bet1-flat/scheduler.gamma");

function runGammaCheck(source: string): { status: number; stderr: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-mutant-"));
  const file = path.join(dir, "mutated.gamma");
  fs.writeFileSync(file, source, "utf8");
  const res = spawnSync(GAMMA_BIN, ["check", file], { encoding: "utf8" });
  return { status: res.status ?? 1, stderr: res.stderr };
}

describe("Mutation gate: 4 SQLite adapter mutants + 12 static checker & type-system checks", () => {
  it("Adapter Mutant M1: createInstance drops initial timers -> caught by wake() / timer test", () => {
    class M1DropInitialTimers extends SqliteGammaStore {
      protected override persistTransitionInTx<S extends StateTag>(
        id: string,
        schemaVer: number,
        expectedVer: number | null,
        nextAttemptId: number,
        res: StepResult<S>,
        isTerminal: boolean,
        now: number,
      ): void {
        const mutated = expectedVer === null ? { ...res, timers: [] } : res;
        super.persistTransitionInTx(id, schemaVer, expectedVer, nextAttemptId, mutated, isTerminal, now);
      }
    }

    const now = 1_000_000;
    const store = new M1DropInitialTimers({ dbPath: ":memory:", bootId: "b1", nowMs: () => now, leaseDurationMs: 120_000 });
    const runner = createRunner(tsBaselineScheduler, store, { execEmit: () => {}, execSend: async () => ({ tag: "Drained" }) });
    runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
    store.claimPendingOutbox("t1", now);

    // Real runner expects DueAt(1_030_000, "RunTimeout"); M1 loses RunTimeout and falls back to 120s outbox_lease!
    const wake = runner.wake("t1");
    assert.notDeepEqual(wake, { kind: "DueAt", dueAtMs: now + 30_000, timerName: "RunTimeout" });
    store.close();
  });

  it("Adapter Mutant M2: resetAbandonedReadonlyToPending ignores expectedClaimGen -> caught by concurrent recovery test", () => {
    class M2IgnoreClaimGenReset extends SqliteGammaStore {
      override resetAbandonedReadonlyToPending(
        id: string,
        attemptId: AttemptId,
        _expectedClaimGen: ClaimGen,
        _now: number,
      ): boolean {
        const info = this.db
          .prepare(`UPDATE outbox SET status = 'Pending', boot_id = NULL, lease_until_ms = NULL WHERE instance_id = ? AND attempt_id = ? AND status = 'Dispatched'`)
          .run(id, attemptId);
        return Number(info.changes) === 1;
      }
    }

    let now = 50_000;
    const store = new M2IgnoreClaimGenReset({ dbPath: ":memory:", bootId: "b1", nowMs: () => now, leaseDurationMs: 5_000 });
    const runner = createRunner(tsBaselineScheduler, store, { execEmit: () => {}, execSend: async () => ({ tag: "NotFound" }) });
    runner.create("t1", { taskId: "t1", childId: "c1", safeWindowMs: NONE });
    const [c1] = store.claimPendingOutbox("t1", now);
    runner.dispatch("t1", { kind: "ChildRuntime.run_child::UncertainCrash", attemptId: c1!.attemptId, claimGen: c1!.claimGen });
    const [p1] = store.claimPendingOutbox("t1", now);
    now += 6_000;
    const stale = store.findAbandonedDispatched("t1", now)[0]!;
    store.resetAbandonedReadonlyToPending("t1", stale.attemptId, stale.claimGen, now);
    store.claimPendingOutbox("t1", now); // live replacement claim (gen 2)

    // Mutant M2 illegally returns true and resets the live replacement claim!
    assert.equal(store.resetAbandonedReadonlyToPending("t1", stale.attemptId, p1!.claimGen, now), true);
    store.close();
  });

  it("Adapter Mutant M3: shouldReplayDeferred checks tag !== prevTag instead of res.entered -> caught by same-state enter test", () => {
    class M3TagDiffReplay extends SqliteGammaStore {
      protected override shouldReplayDeferred(res: StepResult<StateTag>, prevTag: string): boolean {
        return res.nextState.tag !== prevTag;
      }
    }

    type S = { readonly tag: "Active"; readonly ready: boolean; readonly ran: boolean };
    const m: MachineDefinition<S, void> = {
      name: "SameTag",
      version: 1,
      terminalTags: new Set(),
      init: () => ({ nextState: { tag: "Active", ready: false, ran: false }, entered: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] }),
      step: (s, ev) => {
        if (ev.kind === "Work" && !s.ready) return { nextState: s, entered: false, deferred: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
        if (ev.kind === "Work") return { nextState: { ...s, ran: true }, entered: false, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
        return { nextState: { ...s, ready: true }, entered: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };
      },
    };
    const store = new M3TagDiffReplay({ dbPath: ":memory:", bootId: "b1", nowMs: () => 1_000 });
    const runner = createRunner(m, store, { execEmit: () => {}, execSend: async () => ({ tag: "Ok" }) });
    runner.create("x", undefined);
    runner.dispatch("x", { kind: "Work" });
    const afterEnter = runner.dispatch("x", { kind: "Ready" });
    // Mutant M3 leaves deferred Work stranded (ran === false) whereas real runner sets ran === true!
    assert.equal(afterEnter.state.ran, false);
    store.close();
  });

  it("Adapter Mutant M4: retireAttemptInTx fails to mark Settled -> caught by duplicate-reply test", () => {
    class M4NeverRetire extends SqliteGammaStore {
      protected override retireAttemptInTx(_id: string, _attemptId: AttemptId, _claimGen: ClaimGen): boolean {
        return true; // BUG: never transitions Dispatched -> Settled
      }
    }
    const store = new M4NeverRetire({ dbPath: ":memory:", bootId: "b1", nowMs: () => 1_000 });
    const runner = createRunner(tsBaselineScheduler, store, { execEmit: () => {}, execSend: async () => ({ tag: "Ok" }) });
    runner.create("x", { taskId: "x", childId: "c1", safeWindowMs: NONE });
    const [c] = store.claimPendingOutbox("x", 1_000);
    runner.dispatch("x", { kind: "ChildRuntime.run_child::Done", payload: "ok", attemptId: c!.attemptId, claimGen: c!.claimGen });
    const dup = runner.dispatch("x", { kind: "ChildRuntime.run_child::Done", payload: "ok", attemptId: c!.attemptId, claimGen: c!.claimGen });
    // Mutant M4 accepts duplicate instead of rejecting it!
    assert.equal(dup.duplicate, false);
    store.close();
  });

  it("Checker Mutant G1: drop linear r.child on Cancel (skip Draining) -> rejected with E0204", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(
      `enter Draining { child: r.child, target: ToCancelled }`,
      `enter Cancelled`,
    );
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0204/);
  });

  it("Checker Mutant G2: cheat by calling `close r.child` inside on Cancel -> rejected with E0207", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(
      `enter Draining { child: r.child, target: ToCancelled }`,
      `close r.child\n      enter Cancelled`,
    );
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0207/);
  });

  it("Checker Mutant G3: smuggle ambient clock/fetch call -> rejected with E0101", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(`emit Host.log("ping", task_id)`, `let t = ambient_clock()\n      emit Host.log("ping", task_id)`);
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0101/);
  });

  it("Checker Mutant G4: omit WaitingApproval from migrate v1 -> v2 -> rejected with E0401; forward changed inline fields -> E0402", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(`  WaitingApproval(w) => WaitingApproval(w)\n`, "");
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0401/);

    const badForward = src.replace(
      `Running(r)         => Running { child: r.child, retries: r.retries, safe_until_ms: r.safe_until_ms, notes: None }`,
      `Running(r)         => Running(r)`,
    );
    const res2 = runGammaCheck(badForward);
    assert.equal(res2.status, 1);
    assert.match(res2.stderr, /E0402/);
  });

  it("Checker Rule G5: legacy @linear annotation rejected by lexer (zero @ annotations)", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(`child: ChildHandle`, `child: @linear ChildHandle`);
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /unexpected character '@'/);
  });

  it("Checker Rule G6: literal `null` rejected with E0107 (use Option<T>)", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(`notes: None`, `notes: null`);
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0107/);
  });

  it("Checker Rule G7: user-defined generic type rejected (built-in containers only)", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(`type DrainTarget = ToCancelled | ToTimedOut`, `type Box<T> { value: T }\ntype DrainTarget = ToCancelled | ToTimedOut`);
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /user-defined generic type/);
  });

  it("Checker Rule G8: linear propagation rejects terminal state (E0206), linear machine param (E0206), and Set<ChildHandle> (E0208)", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const terminalBad = src.replace(`terminal Cancelled`, `terminal Cancelled { leaked: ChildHandle }`);
    const res1 = runGammaCheck(terminalBad);
    assert.equal(res1.status, 1);
    assert.match(res1.stderr, /E0206/);

    const paramBad = src.replace(`machine TaskScheduler(task_id: String) uses`, `machine TaskScheduler(task_id: String, leaked: ChildHandle) uses`);
    const res2 = runGammaCheck(paramBad);
    assert.equal(res2.status, 1);
    assert.match(res2.stderr, /E0206/);

    const setBad = src.replace(`terminal Cancelled`, `terminal Cancelled { bad_set: Set<ChildHandle> }`);
    const res3 = runGammaCheck(setBad);
    assert.equal(res3.status, 1);
    assert.match(res3.stderr, /E0208/);
  });

  it("Tagged Option<T> survives JSON round-trip losslessly for List<Option<T>> and Option<Option<T>>", () => {
    const listOfOpts: readonly Option<string>[] = [some("a"), NONE, some("b")];
    const nested: readonly Option<Option<string>>[] = [NONE, some(NONE), some(some("x"))];
    assert.deepEqual(JSON.parse(JSON.stringify(listOfOpts)), listOfOpts);
    assert.deepEqual(JSON.parse(JSON.stringify(nested)), nested);
    // Distinct representations: NONE !== some(NONE)
    assert.notDeepEqual(JSON.stringify(NONE), JSON.stringify(some(NONE)));
  });

  it("Checker Rule G9: typed `closes WrongType` rejects closing `r.child` (ChildHandle) with E0207", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src
      .replace(`linear type ChildHandle { child_id: String }`, `linear type ChildHandle { child_id: String }\nlinear type OtherHandle { id: String }`)
      .replace(`-> Done(String)   closes ChildHandle`, `-> Done(String)   closes OtherHandle`);
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0207/);
    assert.match(res.stderr, /OtherHandle/);
  });

  it("Checker Rule G10: undeclared named argument on `send` rejected with E0312", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(
      `send ChildRuntime.cancel_child(task_id, r.child.child_id, timeout: 5s)`,
      `send ChildRuntime.cancel_child(task_id, r.child.child_id, timeout: 5s, magic_flag: 1)`,
    );
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0312/);
  });

  it("Checker Rule G11: state-scoped reply exhaustiveness catches missing in-flight reply (E0602) and unknown ignore typo (E0607)", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const missingReply = src.replace(
      `    on ChildRuntime.run_child::Expired => {\n      send ChildRuntime.cancel_child(task_id, r.child.child_id, timeout: 5s)\n      emit Host.log("child_expired", task_id)\n      enter Draining { child: r.child, target: ToTimedOut }\n    }`,
      ``,
    );
    const res1 = runGammaCheck(missingReply);
    assert.equal(res1.status, 1);
    assert.match(res1.stderr, /E0602/);
    assert.match(res1.stderr, /ChildRuntime\.run_child::Expired/);

    const typoIgnore = src.replace(`ignore RetryChild, Ping`, `ignore RetryChild, Ping, TypoEvent`);
    const res2 = runGammaCheck(typoIgnore);
    assert.equal(res2.status, 1);
    assert.match(res2.stderr, /E0607/);
  });

  it("Checker Rule G12: omitting enum variant `ToTimedOut` from `match d.target` rejected with E0606", () => {
    const src = fs.readFileSync(GAMMA_SRC, "utf8");
    const mutated = src.replace(
      `        ToTimedOut => {\n          emit Host.log("task_timed_out", task_id)\n          enter TimedOut("run_timeout")\n        }\n`,
      ``,
    );
    const res = runGammaCheck(mutated);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /E0606/);
    assert.match(res.stderr, /ToTimedOut/);
  });
});
