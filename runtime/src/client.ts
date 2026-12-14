// Built-in managed client runtime: owns SQLite lifecycle, `wake()`-driven background pump,
// per-send timeout + graceful shutdown AbortSignal wiring, and auto-nudging on every commit.
// Used by generated `create<Machine>(opts)` clients from `gamma build`.

import crypto from "node:crypto";
import { createRunner, type GammaRunner } from "./runner.ts";
import { SqliteGammaStore, type TraceStep } from "./sqlite-store.ts";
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
  /** Unique process boot ID for crash recovery (auto-generated when `db` is a path and omitted). */
  readonly bootId?: string;
  /** Optional clock override (ms) for deterministic tests. */
  readonly nowMs?: () => number;
  /** Optional lease duration override (ms) for claimed Dispatched outbox rows. */
  readonly leaseDurationMs?: number;
  /** Optional observer for TLA+ runtime trace validation (`B_impl <= B_spec`). */
  readonly onTrace?: (step: TraceStep) => void;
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
  const store =
    typeof opts.db === "string"
      ? new SqliteGammaStore({
          dbPath: opts.db,
          bootId: opts.bootId ?? `boot-${crypto.randomUUID().slice(0, 8)}`,
          nowMs: opts.nowMs,
          leaseDurationMs: opts.leaseDurationMs,
          onTrace: opts.onTrace,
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
      .then(() => {
        if (!stopped) nudge();
      })
      .catch((err: unknown) => {
        if (err instanceof ShutdownAbortError || stopped) return;
        onPumpError(err);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }

  function scan(): void {
    scanScheduled = false;
    if (stopped) return;

    clearWakeTimer();
    const now = store.nowMs();
    const activeIds = store.listActiveInstanceIds(machine.name);
    let earliestDueAtMs: number | null = null;

    for (const id of activeIds) {
      const status = runner.wake(id);
      if (status.kind === "RunnableNow") {
        launchPump(id);
      } else if (status.kind === "DueAt") {
        if (earliestDueAtMs === null || status.dueAtMs < earliestDueAtMs) {
          earliestDueAtMs = status.dueAtMs;
        }
      }
    }

    if (!stopped && earliestDueAtMs !== null) {
      scheduleWakeTimer(earliestDueAtMs - now);
    }
  }

  function nudge(): void {
    if (stopped || scanScheduled) return;
    scanScheduled = true;
    queueMicrotask(scan);
  }

  return {
    bootId: store.bootId,
    runner,
    store,

    start(): void {
      if (!stopped) return;
      stopped = false;
      nudge();
    },

    async close(): Promise<void> {
      stopped = true;
      clearWakeTimer();
      shutdownController.abort();
      await Promise.allSettled([...inFlight]);
      if (ownsStore) {
        store.close();
      }
    },

    create(instanceId: string, args: InitArgs): DurableAcceptance<S> {
      const acc = runner.create(instanceId, args);
      nudge();
      return acc;
    },

    dispatch(instanceId: string, event: InboundEvent): DurableAcceptance<S> {
      const acc = runner.dispatch(instanceId, event);
      nudge();
      return acc;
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
