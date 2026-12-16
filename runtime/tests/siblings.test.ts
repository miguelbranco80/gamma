import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createRunner, SqliteGammaStore, type MachineDefinition } from "../src/index.ts";

const waiting = {
  entered: false, nextState: { tag: "Waiting" }, emits: [], timers: [], cancelledAttempts: [], outboxCmds: [],
};
const machine: MachineDefinition<{ tag: string }, string[]> = {
  name: "Parallel", version: 1, terminalTags: new Set(),
  init(operations, next) {
    return { ...waiting, entered: true, outboxCmds: operations.map(kind => ({
      attemptId: next(), kind, timeoutMs: 1000, payload: {}, readonly: true,
    })) };
  },
  step() { return waiting; },
};

test("a failed transport cannot release the pump while its sibling can still commit", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const sent: string[] = [];
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      sent.push(claim.kind);
      if (claim.kind === "First") throw new Error("failed request");
      await blocked;
      return { tag: "Confirmed" };
    },
  });
  runner.create("job", ["First", "Second"]);
  let returned = false;
  const work = assert.rejects(runner.pump("job"), /failed request/).then(() => { returned = true; });
  await nextTurn();
  const early = returned;
  release();
  await work;
  assert.deepEqual(sent, ["First", "Second"]);
  assert.equal(early, false);
  const rows = store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
  assert.deepEqual(rows.map(r => r.status), ["Dispatched", "Settled"]);
});

test("mutating a transport claim cannot redirect an accepted response to a sibling", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      if (claim.attemptId === 2) throw new Error("second request failed");
      Object.assign(claim, { attemptId: 2 });
      return { tag: "Confirmed" };
    },
  });
  runner.create("job", ["Same", "Same"]);
  await assert.rejects(runner.pump("job"), /second request failed/);
  const rows = store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
  assert.deepEqual(rows.map(r => r.status), ["Settled", "Dispatched"]);
});

test("a JavaScript caller omitting the pump ID gets the method signature before SQLite runs", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend() { assert.fail(); },
  });
  runner.create("job", ["First"]);
  // @ts-expect-error Reproduce the call from a plain JavaScript host.
  await assert.rejects(runner.pump(), /pump\(instanceId\).*string instance ID/);
  // @ts-expect-error The bounded loop must give its own signature too.
  await assert.rejects(runner.pumpUntilQuiescent(), /pumpUntilQuiescent\(instanceId\).*string instance ID/);
  assert.equal(runner.wake("job").kind, "RunnableNow");
});

test("an expiry can cancel already claimed siblings before their adapters start", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 10 });
  t.after(() => store.close());
  const sent: string[] = [];
  const runner = createRunner({
    ...machine,
    terminalTags: new Set(["Done"]),
    init(operations, next) {
      return { ...waiting, entered: true, outboxCmds: operations.map(kind => ({
        attemptId: next(), kind, timeoutMs: 1000, payload: {}, readonly: kind !== "Write",
        safeUntilMs: kind === "Write" ? 100 : 10,
      })) };
    },
    step(_, event) {
      assert.equal(event.kind, "First::Expired");
      return { ...waiting, entered: true, nextState: { tag: "Done" } };
    },
  }, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) { sent.push(claim.kind); return { tag: "Confirmed" }; },
  });
  runner.create("job", ["First", "Write", "Last"]);
  const stats = await runner.pump("job");
  assert.deepEqual(sent, []);
  assert.deepEqual(stats, { timersFired: 0, abandonedRecovered: 0, intentsDispatched: 0, intentsExpired: 1 });
  const rows = store.db.prepare("SELECT status, claim_gen FROM outbox ORDER BY attempt_id").all();
  assert.deepEqual(rows.map(r => [r.status, r.claim_gen]), [["Settled", 1], ["Cancelled", 1], ["Cancelled", 1]]);
});

for (const via of ["adapter", "clock"]) test("a reentrant " + via + " can cancel just one later sibling", async t => {
  let hook: (() => void) | undefined;
  const store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "test",
    nowMs() {
      const cancel = hook;
      hook = undefined;
      cancel?.();
      return 100;
    },
  });
  t.after(() => store.close());
  const sent: number[] = [];
  const runner = createRunner({
    ...machine,
    step(_, event) { return event.kind === "Stop" ? { ...waiting, cancelledAttempts: [2] } : waiting; },
  }, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      sent.push(claim.attemptId);
      if (claim.attemptId === 1) {
        const cancel = () => runner.dispatch("job", { kind: "Stop" });
        if (via === "clock") hook = cancel;
        else cancel();
      }
      return { tag: "Confirmed" };
    },
  });
  runner.create("job", ["Same", "Same", "Same"]);
  const stats = await runner.pump("job");
  assert.deepEqual(sent, [1, 3]);
  assert.equal(stats.intentsDispatched, 2);
});

test("handoff skips a changed generation or boot, but an elapsed lease alone keeps its local owner", async t => {
  let now = 100;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "here", nowMs: () => now, leaseDurationMs: 10 });
  t.after(() => store.close());
  const sent: string[] = [];
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      sent.push(claim.kind);
      if (claim.kind === "First") {
        // Independently disturb one part of the durable identity at a time.
        store.db.exec(`UPDATE outbox SET claim_gen = 2 WHERE attempt_id = 2;
          UPDATE outbox SET boot_id = 'other' WHERE attempt_id = 3;
          UPDATE outbox SET kind = 'Other' WHERE attempt_id = 4;`);
        now = 110;
      }
      return { tag: "Confirmed" };
    },
  });
  runner.create("job", ["First", "NewGeneration", "NewBoot", "NewRoute", "Live"]);
  const stats = await runner.pump("job");
  assert.deepEqual(sent, ["First", "Live"]);
  assert.equal(stats.intentsDispatched, 2);
});
