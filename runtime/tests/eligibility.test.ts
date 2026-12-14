import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner, SqliteGammaStore, type MachineDefinition, type StepResult } from "../src/index.ts";

type Control = { alarm?: number; kind?: "Write" | "Read"; lease?: number | "old"; queued: boolean };
type State = { tag: string };

function step(next: () => number, kind?: string): StepResult<State> {
  return {
    nextState: { tag: "Open" }, entered: false, emits: [], cancelledAttempts: [], timers: [],
    outboxCmds: kind ? [{ attemptId: next(), kind, timeoutMs: 1000, payload: {}, readonly: kind === "Read" }] : [],
  };
}
const machine: MachineDefinition<State, Control> = {
  name: "Select", version: 1, terminalTags: new Set(["Closed"]),
  init({ alarm, kind }, next) {
    return { ...step(next, kind), entered: true,
      timers: alarm === undefined ? [] : [{ name: "Alarm", delayMs: alarm }] };
  },
  step(_, event, next) { return step(next, event.kind === "Enqueue" ? "Extra" : undefined); },
};

async function check(input: Control) {
  const { alarm, kind, lease, queued } = input;
  let now = 1000;
  const store = new SqliteGammaStore({
    dbPath: ":memory:", nowMs: () => now, bootId: "new",
    leaseDurationMs: typeof lease === "number" ? lease : 2000,
  });
  const sent: string[] = [];
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend(c) { sent.push(c.kind); return { tag: "OK" }; },
  });
  try {
    runner.create("j", input);
    if (kind) {
      assert.equal(store.claimPendingOutbox("j", now).length, 1);
      if (lease === "old") store.db.exec("UPDATE outbox SET boot_id = 'old'");
    }
    if (queued) runner.dispatch("j", { kind: "Enqueue" });
    now = 1030;

    // The oracle uses the scenario inputs. It never queries a queue or a selector.
    const lost = lease === "old" || lease === 29 || lease === 30;
    const due = alarm === 29 || alarm === 30;
    const next = alarm === 31 ? { kind: "DueAt", dueAtMs: 1031, timerName: "Alarm" }
      : lease === 31 ? { kind: "DueAt", dueAtMs: 1031, timerName: "outbox_lease" }
      : { kind: "Blocked" };
    const reason = lost ? "abandoned_dispatched" : due ? "due_timer:Alarm" : queued ? "pending_outbox" : null;
    const msg = JSON.stringify(input);
    assert.deepEqual(runner.wake("j"), reason ? { kind: "RunnableNow", reason } : next, msg);
    const expected = [...(lost && kind === "Read" ? ["Read"] : []), ...(queued ? ["Extra"] : [])];
    assert.deepEqual(await runner.pump("j"), {
      abandonedRecovered: Number(lost), timersFired: Number(due),
      intentsDispatched: expected.length, intentsExpired: 0,
    }, msg);
    assert.deepEqual(sent, expected, msg);
    assert.deepEqual(runner.wake("j"), next, msg);
  } finally { store.close(); }
}

test("wake advice and a forced sweep agree with 72 independent combinations at 30 ms", async () => {
  for (const alarm of [undefined, 29, 30, 31]) {
    for (const queued of [false, true]) {
      await check({ alarm, queued });
      for (const kind of ["Write", "Read"] as const) {
        for (const lease of [29, 30, 31, "old"] as const) await check({ alarm, queued, kind, lease });
      }
    }
  }
});

test("a due timer can cancel a pending command before the claim phase", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "b", nowMs: () => 1000 });
  t.after(() => store.close());
  const close: typeof machine = {
    ...machine,
    step(_, event, next) {
      assert.equal(event.kind, "Alarm");
      return { ...step(next), nextState: { tag: "Closed" }, entered: true };
    },
  };
  const runner = createRunner(close, store, {
    execEmit() { assert.fail(); }, async execSend() { assert.fail("stale write"); },
  });
  runner.create("a", { alarm: 0, kind: "Write", queued: false });
  assert.deepEqual(runner.wake("a"), { kind: "RunnableNow", reason: "due_timer:Alarm" });
  assert.equal((await runner.pump("a")).intentsDispatched, 0);
  assert.deepEqual(runner.wake("a"), { kind: "Blocked" });
});
