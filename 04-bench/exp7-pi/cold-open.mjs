// Copied next to wake.ts and the temporary copy of the Pi reproduction.
import assert from "node:assert/strict";
import { plan, active } from "./wake.ts";

export async function coldOpen(host, context) {
  const { harness, limit } = host;
  const { tasks } = await harness.inspect(context);
  const choices = tasks.map(({ record, state }) => plan({
    abandon: record.abandonOnRestart === true,
    pending: record.state.status === "pending",
    restarts: record.restarts ?? 0,
    limit,
    blocked: state.kind === "blocked",
    migrationFailed: state.reason === "migration_failed",
  }));
  const native = harness.wake();
  const wake = { ...native, active: choices.reduce(active, native.active) };
  return { native, wake, plans: choices.map(p => p.tag) };
}

// Exercise extra snapshots with the same Pi helpers. Force a pass even for
// Park to measure whether any task actually changes on that same database.
export async function controls({ CTX, ROOT_CONVERSATION_ID, defineTask, SleepSignal, HoldForever, openSqliteHarness, waitUntil, flush }) {
  let now = 1000;
  const Nap = defineTask({
    name: "gamma.nap", version: 1, initial: () => ({ phase: "start" }),
    phases: {
      start: async (_, rt, ctx) => rt.sleepUntil(rt.now() + 1000, { phase: "after" }, ctx),
      after: async (_, rt, ctx) => rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "ok" } }), ctx),
    },
    abort: async (_, rt, ctx) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  });

  async function trial(name, task, initial, abandon, registered, limit, time) {
    now = 1000;
    const open = tasks => openSqliteHarness(name + ".sqlite", tasks, { now: () => now, settings: { restartLimit: limit } });
    const first = await open([task]);
    const id = await first.harness.commit(tx => tx.createTask(task, {}, {
      ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID, abandonOnRestart: abandon,
    }), CTX);
    if (initial !== "pending") {
      first.harness.resume();
      await waitUntil(async () => (await first.harness.getTask(id, CTX)).state.status === initial);
    }
    if (initial !== "running") await first.harness.close(CTX);
    await first.storage.close(CTX);
    now = time;
    const second = await open(registered ? [task] : []);
    try {
      await flush(8);
      const { native, wake, plans } = await coldOpen(second, CTX);
      if (name === "early") assert.equal(wake.at, 2000);
      second.harness.resume();
      if (wake.active) await waitUntil(async () => {
        const row = await second.harness.getTask(id, CTX);
        return row.state.status === (name === "ready" ? "sleeping" : "terminal");
      });
      await flush(8);
      const { state } = await second.harness.getTask(id, CTX);
      const outcome = state.outcome?.status ?? state.status;
      console.log(name, "Pi", native.active, "plan", plans[0], "combined", wake.active, "observed", outcome);
      return [native.active, plans, wake.active, outcome];
    } finally {
      await second.harness.close(CTX);
      await second.storage.close(CTX);
    }
  }

  // Initial snapshot, abandon, registered, restart limit, cold clock, expected observations.
  for (const [args, expected] of [
    [["early", Nap, "sleeping", false, true, 5, 1999], [false, ["Park"], false, "sleeping"]],
    [["due", Nap, "sleeping", false, true, 5, 2000], [true, ["Park"], true, "completed"]],
    [["quiet", SleepSignal, "sleeping", false, true, 5, 1000], [false, ["Park"], false, "sleeping"]],
    [["below", HoldForever, "running", false, false, 2, 1000], [false, ["Park"], false, "pending"]],
    [["limit", HoldForever, "running", false, false, 1, 1000], [false, ["Fault"], true, "faulted"]],
    [["ready", SleepSignal, "pending", false, true, 5, 1000], [true, ["Run"], true, "sleeping"]],
    [["missing", SleepSignal, "pending", false, false, 5, 1000], [false, ["Park"], false, "pending"]],
    [["abandon", SleepSignal, "sleeping", true, true, 5, 1000], [false, ["Abandon"], true, "aborted"]],
  ]) assert.deepEqual(await trial(...args), expected);
}
