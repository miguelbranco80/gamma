// Built-in managed client runtime: owns SQLite lifecycle, `wake()`-driven background pump,
// per-send timeout + graceful shutdown AbortSignal wiring, and auto-nudging on every commit.
// Used by generated `create<Machine>(opts)` clients from `gamma build`.

import crypto from "node:crypto";
import { subscribe } from "./execution.ts";
import { createRunner, type GammaRunner } from "./runner.ts";
import { SqliteGammaStore, type SqliteStoreOptions, type TraceStep } from "./sqlite-store.ts";
import {
  ShutdownAbortError,
  type DurableAcceptance,
  type EmitCmd,
  type InboundEvent,
  type MachineDefinition,
  type MachineSnapshot,
  type OutboxClaim,
  type SendContext,
  type SendReply,
  type StateTag,
} from "./types.ts";

export interface MachineClientOptions<Externals> {
  /** SQLite database file path (`"./state.sqlite"` or `":memory:"`), OR a pre-opened `SqliteGammaStore`. */
  readonly db: string | SqliteGammaStore;
  /** With a path, reserve recovery until close. Configure a borrowed store directly. */
  readonly exclusiveRecovery?: SqliteStoreOptions["exclusiveRecovery"];
  /** Unique process boot ID for crash recovery (auto-generated when `db` is a path and omitted). */
  readonly bootId?: string;
  /** Optional clock override (ms) for deterministic tests. */
  readonly nowMs?: () => number;
  /** Configure a shared store directly. */
  readonly enforceClockOrder?: SqliteStoreOptions["enforceClockOrder"];
  /** Optional lease duration override (ms) for claimed Dispatched outbox rows. */
  readonly leaseDurationMs?: number;
  /** Optional observer for TLA+ runtime trace validation (`B_impl <= B_spec`). */
  readonly onTrace?: (step: TraceStep) => void;
  /** With a path, check the saved parameters against an independent record.
   * For a shared store, configure this on the store itself. */
  readonly verifyContext?: SqliteStoreOptions["verifyContext"];
  /** Typed handlers for every `external` block declared in the `.gamma` module. */
  readonly externals: Externals;
  /** Safety upper bound on background wake timer sleep when active instances exist (ms). */
  readonly maxIdlePollMs?: number;
  /** Optional error callback for unexpected background pump errors. */
  readonly onPumpError?: (err: unknown) => void;
}

export interface ManagedMachineRuntime<S extends StateTag, InitArgs> {
  readonly bootId: string;
  readonly runner: GammaRunner<S, InitArgs>;
  readonly store: SqliteGammaStore;
  start(): void;
  close(): Promise<void>;
  create(instanceId: string, args: InitArgs): DurableAcceptance<S>;
  dispatch(instanceId: string, event: InboundEvent): DurableAcceptance<S>;
  get(instanceId: string): MachineSnapshot<S> | null;
}

export function createManagedMachine<
  S extends StateTag,
  InitArgs,
  OldS extends StateTag,
  Ctx,
  Externals,
>(
  machine: MachineDefinition<S, InitArgs, OldS, Ctx>,
  opts: MachineClientOptions<Externals>,
  handlers: {
    execEmit(cmd: EmitCmd): void;
    execSend(claim: OutboxClaim, ctx: SendContext): Promise<SendReply>;
  },
): ManagedMachineRuntime<S, InitArgs> {
  const ownsStore = typeof opts.db === "string";
  if (!ownsStore && opts.verifyContext !== undefined) {
    throw new TypeError("Configure verifyContext on the shared store");
  }
  if (!ownsStore && opts.enforceClockOrder !== undefined) {
    throw new TypeError("Configure enforceClockOrder on the shared store");
  }
  if (!ownsStore && opts.exclusiveRecovery !== undefined) {
    throw new TypeError("Configure exclusiveRecovery on the shared store");
  }
  const store =
    typeof opts.db === "string"
      ? new SqliteGammaStore({
          dbPath: opts.db,
          exclusiveRecovery: opts.exclusiveRecovery,
          bootId: opts.bootId ?? `boot-${crypto.randomUUID().slice(0, 8)}`,
          nowMs: opts.nowMs,
          enforceClockOrder: opts.enforceClockOrder,
          leaseDurationMs: opts.leaseDurationMs,
          onTrace: opts.onTrace,
          verifyContext: opts.verifyContext,
        })
      : opts.db;

  const shutdownController = new AbortController();
  const maxIdlePollMs = opts.maxIdlePollMs ?? 1_000;
  const onPumpError =
    opts.onPumpError ??
    ((err: unknown) => {
      process.stderr.write(
        `[@gamma/runtime] pump error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
      );
    });

  const runner = createRunner(machine, store, {
    execEmit: (cmd) => handlers.execEmit(cmd),
    execSend: async (claim) => {
      if (shutdownController.signal.aborted) {
        throw new ShutdownAbortError();
      }
      // Keep a pending manual pump alive until the declared deadline. An
      // adapter may ignore AbortSignal, so race its answer with that deadline.
      const deadline = new AbortController();
      const signal = AbortSignal.any([deadline.signal, shutdownController.signal]);
      const ctx: SendContext = {
        instanceId: claim.instanceId,
        attemptId: claim.attemptId,
        claimGen: claim.claimGen,
        timeoutMs: claim.timeoutMs,
        safeUntilMs: claim.safeUntilMs,
        signal,
        isShuttingDown: () => shutdownController.signal.aborted,
      };
      const timer = setTimeout(() => deadline.abort(), claim.timeoutMs);
      let stop: () => void;
      const interrupted = new Promise<SendReply>((resolve, reject) => {
        stop = () => shutdownController.signal.aborted
          ? reject(new ShutdownAbortError())
          : resolve({ tag: "TimedOut" });
        signal.addEventListener("abort", stop, { once: true });
      });
      try {
        const reply = await Promise.race([interrupted, handlers.execSend(claim, ctx)]);
        if (shutdownController.signal.aborted) throw new ShutdownAbortError();
        return reply;
      } catch (err) {
        if (shutdownController.signal.aborted) throw new ShutdownAbortError();
        if (deadline.signal.aborted) return { tag: "TimedOut" };
        throw err;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop!);
      }
    },
  });

  // Built-in `wake()`-driven background pump loop
  let stopped = true;
  let scanScheduled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const inFlight = new Set<Promise<void>>();
  let unsubscribe: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let scans = 0;

  function failed(error: unknown): void {
    if (stopped) return;
    // A rolled-back claim or failed scan may leave no commit to observe.
    // Keep a separate retry so other scans cannot cancel it, and never
    // spin on an immediately runnable row that repeatedly fails validation.
    retry ??= setTimeout(() => {
      retry = undefined;
      nudge();
    }, maxIdlePollMs);
    try { onPumpError(error); } catch { /* reporting must not stop recovery */ }
  }

  function clearWakeTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleWakeTimer(delayMs: number): void {
    clearWakeTimer();
    if (stopped) return;
    const bounded = Math.max(1, Math.min(delayMs, maxIdlePollMs));
    timer = setTimeout(() => {
      timer = null;
      nudge();
    }, bounded);
  }

  function launchPump(instanceId: string): void {
    const task = runner
      .pump(instanceId)
      .then(() => {}, failed)
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }

  function scan(): void {
    scanScheduled = false;
    if (stopped) return;

    clearWakeTimer();
    try { drive(); } catch (err) { failed(err); }
  }

  function drive(): void {
    const activeIds = store.listActiveInstanceIds(machine.name);
    let earliestDueAtMs: number | null = null;

    for (const id of activeIds) {
      if (stopped) return;
      let status;
      try { status = runner.wake(id); }
      catch (err) { failed(err); continue; }
      if (status.kind === "RunnableNow") {
        launchPump(id);
      } else if (status.kind === "DueAt") {
        if (earliestDueAtMs === null || status.dueAtMs < earliestDueAtMs) {
          earliestDueAtMs = status.dueAtMs;
        }
      }
    }

    if (!stopped && earliestDueAtMs !== null) {
      scheduleWakeTimer(earliestDueAtMs - store.nowMs());
    }
  }

  function nudge(): void {
    if (stopped || scanScheduled) return;
    scanScheduled = true;
    // Immediate replies can generate another command indefinitely. Yield
    // periodically so timers, I/O and shutdown callbacks still get a turn.
    if (++scans < 32) queueMicrotask(scan);
    else {
      scans = 0;
      setImmediate(scan);
    }
  }

  return {
    bootId: store.bootId,
    runner,
    store,

    start(): void {
      if (!stopped) return;
      if (shutdownController.signal.aborted) throw new Error("Client is closed");
      stopped = false;
      unsubscribe = subscribe(store, nudge);
      nudge();
    },

    async close(): Promise<void> {
      stopped = true;
      unsubscribe?.();
      clearTimeout(retry);
      clearWakeTimer();
      shutdownController.abort();
      // An adapter may call close synchronously during launchPump.
      await Promise.resolve();
      await Promise.allSettled([...inFlight]);
      if (ownsStore) {
        store.close();
      }
    },

    create(instanceId: string, args: InitArgs): DurableAcceptance<S> {
      return runner.create(instanceId, args);
    },

    dispatch(instanceId: string, event: InboundEvent): DurableAcceptance<S> {
      return runner.dispatch(instanceId, event);
    },

    get(instanceId: string): MachineSnapshot<S> | null {
      const cur = runner.getState(instanceId);
      if (!cur) return null;
      return {
        version: cur.version,
        schemaVer: cur.schemaVer,
        state: cur.state,
        wake: runner.wake(instanceId),
      };
    },
  };
}
