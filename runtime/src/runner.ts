import { snapshotValue } from "./protocol.ts";
import { reserve } from "./execution.ts";
import type { SqliteGammaStore } from "./sqlite-store.ts";
import type {
  DurableAcceptance,
  InboundEvent,
  MachineDefinition,
  OutboxClaim,
  PumpStats,
  RunnerEffects,
  StateTag,
  WakeStatus,
} from "./types.ts";

export interface GammaRunner<S extends StateTag, InitArgs> {
  /**
   * Durably accept creation of a new instance and return immediately.
   * Decoupled from external transport execution (drive effects via `pump(instanceId)`).
   */
  create(instanceId: string, args: InitArgs): DurableAcceptance<S>;

  /**
   * Durably accept an inbound event and return immediately.
   * Drive effects separately via `pump(instanceId)`.
   */
  dispatch(instanceId: string, event: InboundEvent): DurableAcceptance<S>;

  /**
   * Calling either pump inside a transaction throws synchronously.
   * Independently drive all ready work for `instanceId`:
   * 1. Recover abandoned `Dispatched` outbox claims (CAS on claimGen)
   * 2. Fire due `Active` timers (exact-once via timerId)
   * 3. Claim `Pending` outbox rows, re-check fresh `safe_until` right before send, execute `execSend`,
   *    and feed replies back into `dispatch()` tagged with `(attemptId, claimGen)`
   */
  pump(instanceId: string): Promise<PumpStats>;

  /** Run `pump(instanceId)` repeatedly until `wake()` is no longer `"RunnableNow"` (bounded by `maxRounds`). */
  pumpUntilQuiescent(instanceId: string, maxRounds?: number): Promise<PumpStats>;

  /** Mechanically derived wakeup status (`RunnableNow | DueAt | Blocked`). */
  wake(instanceId: string): WakeStatus;

  /** Read current persisted state. */
  getState(instanceId: string): { version: number; schemaVer: number; state: S } | null;

  /** Expose raw store for tests & diagnostics. */
  readonly store: SqliteGammaStore;
}

export function createRunner<S extends StateTag, InitArgs, OldS extends StateTag = S, Ctx = unknown>(
  machine: MachineDefinition<S, InitArgs, OldS, Ctx>,
  store: SqliteGammaStore,
  effects: RunnerEffects,
): GammaRunner<S, InitArgs> {
  function emitAll(acc: DurableAcceptance<S>): DurableAcceptance<S> {
    store.emitAfterCommit(acc.emits, cmd => effects.execEmit(cmd));
    return acc;
  }

  function create(instanceId: string, args: InitArgs): DurableAcceptance<S> {
    return emitAll(store.createInstance(machine, instanceId, args));
  }

  function dispatch(instanceId: string, event: InboundEvent): DurableAcceptance<S> {
    return emitAll(store.dispatchEvent(machine, instanceId, event));
  }

  async function executeClaim(claim: OutboxClaim, claimedAt: number): Promise<"dispatched" | "expired" | "inactive"> {
    // Re-sample time after claiming. Earlier expiries, adapters or even the
    // clock callback can synchronously cancel a sibling before handoff.
    const sendNow = store.nowMs();
    if (!store.checkHandoff(claim, claimedAt, sendNow)) return "inactive";
    if (claim.safeUntilMs !== null && sendNow >= claim.safeUntilMs) {
      dispatch(claim.instanceId, {
        kind: `${claim.kind}::Expired`,
        payload: { at: sendNow },
        attemptId: claim.attemptId,
        claimGen: claim.claimGen,
      });
      return "expired";
    }

    // A transport may mutate its argument. Keep the claimed route private.
    const response = await effects.execSend(structuredClone(claim));
    const reply = machine.protocol ? snapshotValue(response) : response;
    machine.protocol?.reply(claim.kind, reply);
    dispatch(claim.instanceId, {
      kind: `${claim.kind}::${reply.tag}`,
      payload: reply.value,
      attemptId: claim.attemptId,
      claimGen: claim.claimGen,
    });
    return "dispatched";
  }

  async function pump(instanceId: string): Promise<PumpStats> {
    if (typeof instanceId !== "string") throw new TypeError("pump(instanceId) needs a string instance ID.");
    store.assertOwner(instanceId, machine.name);
    let abandonedRecovered = 0;
    let timersFired = 0;
    let intentsDispatched = 0;
    let intentsExpired = 0;

    // 1. Recover abandoned Dispatched outbox rows (dead bootId or expired lease)
    const recoverNow = store.nowMs();
    for (const stale of store.findAbandonedDispatched(instanceId, recoverNow)) {
      if (stale.readonly) {
        const reset = store.resetAbandonedReadonlyToPending(
          instanceId,
          stale.attemptId,
          stale.claimGen,
          store.nowMs(),
        );
        if (reset) abandonedRecovered += 1;
      } else {
        const acc = dispatch(instanceId, {
          kind: `${stale.kind}::UncertainCrash`,
          payload: { attemptId: stale.attemptId },
          attemptId: stale.attemptId,
          claimGen: stale.claimGen,
        });
        if (acc.accepted) abandonedRecovered += 1;
      }
    }

    // 2. Fire due Active timers (exact-once via timerId retirement inside dispatch)
    for (const timer of store.findDueTimers(instanceId, store.nowMs())) {
      const acc = dispatch(instanceId, {
        kind: timer.name,
        payload: { at: timer.dueAtMs },
        timerId: timer.timerId,
      });
      if (acc.accepted && !acc.duplicate) timersFired += 1;
    }

    // 3. Claim Pending outbox intents (incrementing claimGen) and dispatch them concurrently
    //    so multi-send states (e.g. parallel Budget + Compliance) never head-of-line block each other.
    const claimedAt = store.nowMs();
    const claims = store.claimPendingOutbox(instanceId, claimedAt, machine.protocol?.command);
    // Keep ownership of the round for close(), but release each reservation
    // as soon as its own call and reply handling finish, even on rejection.
    const release = claims.map(claim => reserve(store, claim));
    const results = await Promise.allSettled(claims.map((claim, i) =>
      executeClaim(claim, claimedAt).finally(release[i]!)));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      if (result.value === "expired") intentsExpired += 1;
      else if (result.value === "dispatched") intentsDispatched += 1;
    }

    return { timersFired, abandonedRecovered, intentsDispatched, intentsExpired };
  }

  async function pumpUntilQuiescent(instanceId: string, maxRounds = 32): Promise<PumpStats> {
    if (typeof instanceId !== "string") throw new TypeError("pumpUntilQuiescent(instanceId) needs a string instance ID.");
    let timersFired = 0;
    let abandonedRecovered = 0;
    let intentsDispatched = 0;
    let intentsExpired = 0;

    for (let round = 0; round < maxRounds; round++) {
      if (store.deriveWake(instanceId).kind !== "RunnableNow") break;
      const s = await pump(instanceId);
      timersFired += s.timersFired;
      abandonedRecovered += s.abandonedRecovered;
      intentsDispatched += s.intentsDispatched;
      intentsExpired += s.intentsExpired;
      if (
        s.timersFired === 0 &&
        s.abandonedRecovered === 0 &&
        s.intentsDispatched === 0 &&
        s.intentsExpired === 0
      ) {
        break;
      }
    }

    return { timersFired, abandonedRecovered, intentsDispatched, intentsExpired };
  }

  // Check synchronously, before creating a promise. Even a rejected
  // transaction callback must never let a pump observe uncommitted rows.
  function requireCommit(): void {
    if (store.db.isTransaction) throw new Error("Cannot pump inside a SQLite transaction. Pump after commit.");
  }

  return {
    create,
    dispatch,
    pump(id) { requireCommit(); return pump(id); },
    pumpUntilQuiescent(id, rounds) { requireCommit(); return pumpUntilQuiescent(id, rounds); },
    wake: (id) => store.deriveWake(id),
    getState: (id) => {
      store.assertOwner(id, machine.name);
      const saved = store.getState<S>(id);
      if (saved) machine.protocol?.state(saved.schemaVer, saved.state);
      return saved;
    },
    store,
  };
}
