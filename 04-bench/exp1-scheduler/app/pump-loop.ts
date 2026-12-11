// `wake()`-driven background pump loop.
//
// Reads all non-terminal instances from SQLite, drives every `RunnableNow` instance
// concurrently via `runner.pump(id)`, and sleeps until the earliest `DueAt` deadline
// (no polling busy-loops; wakes immediately on `nudge()` from HTTP handlers or replies).

import { ShutdownAbortError } from "./host-adapter.ts";
import type { GammaRunner } from "../runner/runner.ts";
import type { StateTag } from "../runner/types.ts";

export interface PumpLoop {
  start(): void;
  nudge(): void;
  stop(): Promise<void>;
  inFlightCount(): number;
}

export interface PumpLoopOptions {
  /** Safety upper bound on timer sleep when active instances exist (ms). */
  readonly maxIdleMs?: number;
  readonly onError?: (err: unknown) => void;
}

export function createPumpLoop<S extends StateTag, InitArgs>(
  runner: GammaRunner<S, InitArgs>,
  opts: PumpLoopOptions = {},
): PumpLoop {
  const maxIdleMs = opts.maxIdleMs ?? 1_000;
  const onError =
    opts.onError ??
    ((err: unknown) => {
      process.stderr.write(`[pump-loop] error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    });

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
    const bounded = Math.max(1, Math.min(delayMs, maxIdleMs));
    timer = setTimeout(() => {
      timer = null;
      nudge();
    }, bounded);
  }

  function launchPump(instanceId: string): void {
    // Everything in `runner.pump()` up to the first `await execSend()` runs
    // synchronously inside SQLite (`findAbandonedDispatched`, `findDueTimers`,
    // `claimPendingOutbox`), so Pending rows flip to Dispatched before scan() continues.
    const task = runner
      .pump(instanceId)
      .then(() => {
        if (!stopped) nudge();
      })
      .catch((err: unknown) => {
        if (err instanceof ShutdownAbortError || stopped) return;
        onError(err);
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
    const now = runner.store.nowMs();
    const activeIds = runner.store.listActiveInstanceIds();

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
    start(): void {
      if (!stopped) return;
      stopped = false;
      nudge();
    },

    nudge,

    async stop(): Promise<void> {
      stopped = true;
      clearWakeTimer();
      await Promise.allSettled([...inFlight]);
    },

    inFlightCount(): number {
      return inFlight.size;
    },
  };
}
