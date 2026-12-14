import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import {
  createManagedMachine, createRunner, SqliteGammaStore,
  type MachineDefinition, type SendReply, type StepResult,
} from "../src/index.ts";

type State = { tag: string };
function step(tag: string): StepResult<State> {
  return { entered: true, nextState: { tag }, emits: [], timers: [], outboxCmds: [], cancelledAttempts: [] };
}

const job: MachineDefinition<State, string[]> = {
  name: "Job", version: 1, terminalTags: new Set(["Done", "Review"]),
  init(operations, next) {
    return { ...step("Running"), outboxCmds: operations.map(kind => ({
      attemptId: next(), kind, timeoutMs: 60_000, payload: {}, readonly: kind === "Read",
    })) };
  },
  step(_, event) {
    if (event.kind === "Write::UncertainCrash") return step("Review");
    if (event.kind === "Read::Saved") return { ...step("Running"), entered: false };
    return step("Done");
  },
};

for (const operation of ["Write", "Read"]) {
  test("a second job cannot recover a live " + operation + " at lease expiry", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    const client = createManagedMachine(job, { db: ":memory:", externals: {} }, {
      execEmit() { assert.fail(); },
      async execSend(claim) {
        calls.push(claim.instanceId);
        if (claim.instanceId === "a") await gate;
        return { tag: "Saved" };
      },
    });
    t.after(async () => { release(); await client.close(); });
    client.create("a", [operation]);
    client.start();
    await turn();
    t.mock.timers.tick(30_000);
    client.create("b", ["Write"]);
    await turn();
    assert.equal(client.get("b")?.state.tag, "Done");
    assert.equal(client.get("a")?.state.tag, "Running");
    assert.equal(client.get("a")?.wake.kind, "Blocked");
    assert.deepEqual(calls, ["a", "b"]);
    release();
    await turn();
    assert.equal(client.get("a")?.state.tag, operation === "Read" ? "Running" : "Done");
    assert.equal(client.store.db.prepare("SELECT status FROM outbox WHERE instance_id = 'a'").get()?.status, "Settled");
  });
}

test("reserve the whole group before calling any adapter and release each failed attempt separately", async t => {
  let now = 100;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "here", nowMs: () => now, leaseDurationMs: 10 });
  t.after(() => store.close());
  let finish!: (r: SendReply) => void;
  const gate = new Promise<SendReply>(resolve => { finish = resolve; });
  const reads: number[] = [];
  const other = createRunner(job, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) { reads.push(claim.claimGen); return { tag: "Saved" }; },
  });
  const observed: string[] = [];
  const local = createRunner(job, store, {
    execEmit() { assert.fail(); },
    async execSend(claim) {
      if (claim.kind === "Write") return gate;
      now = 110;
      observed.push(other.wake("j").kind);
      throw Error("read failed");
    },
  });
  local.create("j", ["Read", "Write"]);
  const round = assert.rejects(local.pump("j"), /read failed/);
  try {
    await turn();
    assert.deepEqual(observed, ["Blocked"]);
    assert.deepEqual(store.findAbandonedDispatched("j", now).map(c => c.kind), ["Read"]);
    assert.equal(other.wake("j").kind, "RunnableNow");
    assert.equal((await other.pump("j")).abandonedRecovered, 1);
    assert.deepEqual(reads, [2]);
    assert.equal(other.wake("j").kind, "Blocked");
  } finally {
    finish({ tag: "Saved" });
    await round;
  }
  assert.equal(local.getState("j")?.state.tag, "Done");
});

test("expired local readonly claims resist a direct conditional reset until the transport ends", async t => {
  let now = 100;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "b", nowMs: () => now, leaseDurationMs: 10 });
  t.after(() => store.close());
  let fail!: (e: Error) => void;
  const gate = new Promise<SendReply>((_, reject) => { fail = reject; });
  const runner = createRunner(job, store, {
    execEmit() { assert.fail(); },
    execSend: () => gate,
  });
  runner.create("one", ["Read"]);
  const first = assert.rejects(runner.pump("one"), /lost/);
  now += 10;
  const reset = store.resetAbandonedReadonlyToPending("one", 1, 1, now);
  fail(Error("lost"));
  await first;
  assert.equal(reset, false);
  assert.equal(store.resetAbandonedReadonlyToPending("one", 1, 1, now), true);
});
