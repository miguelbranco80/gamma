import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { createManagedMachine, SqliteGammaStore, type MachineDefinition, type StepResult,
  type OutboxClaim, type SendReply } from "../src/index.ts";

type State = { tag: string };
type Init = { calls: string[]; alarm?: number };
function step(tag: string, next: () => number, calls: string[] = []): StepResult<State> {
  return {
    nextState: { tag }, entered: tag !== "Waiting", emits: [], timers: [], cancelledAttempts: [],
    outboxCmds: calls.map(kind => ({
      kind, attemptId: next(), readonly: kind !== "Save", timeoutMs: 5000, payload: {},
    })),
  };
}
const machine: MachineDefinition<State, Init> = {
  name: "Drive", version: 1, terminalTags: new Set(["Done", "Expired", "Review"]),
  init({ calls, alarm }, next) {
    return { ...step("Waiting", next, calls), entered: true,
      timers: alarm === undefined ? [] : [{ name: "Alarm", delayMs: alarm }] };
  },
  step(_, event, next) {
    switch (event.kind) {
      case "Fast::Ready": return step("Waiting", next, ["Next"]);
      case "Slow::Ready": return step("Waiting", next);
      case "Alarm": return step("Expired", next);
      case "Save::UncertainCrash": return step("Review", next);
      default: return step("Done", next);
    }
  },
};

function drive(t: TestContext, send: (claim: OutboxClaim) => Promise<SendReply>, db?: SqliteGammaStore) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const errors: string[] = [];
  const client = createManagedMachine(machine, {
    db: db ?? ":memory:", leaseDurationMs: 200, maxIdlePollMs: 250, externals: {},
    onPumpError(e) { errors.push((e as Error).message); throw Error("broken observer"); },
  }, { execEmit() { assert.fail(); }, execSend: send });
  t.after(() => client.close());
  const state = () => client.get("a")!.state.tag;
  async function tick(n: number) { t.mock.timers.tick(n); await turn(); }
  return { client, errors, state, tick };
}

const pending = () => new Promise<never>(() => {});

test("rejected write is recovered at lease expiry even if its error observer throws", async t => {
  const { client, state, errors, tick } = drive(t, async () => { throw Error("lost"); });
  client.create("a", { calls: ["Save"] });
  client.start();
  await turn();
  assert.deepEqual(errors, ["lost"]);
  await tick(199);
  assert.equal(state(), "Waiting");
  await tick(1);
  assert.equal(state(), "Review");
  await tick(2000);
  assert.deepEqual(errors, ["lost"]);
});

test("a rejected read is retried on its own lease while a sibling is still blocked", async t => {
  const calls: string[] = [];
  const { client, state, tick } = drive(t, async c => {
    calls.push(c.kind + c.claimGen);
    if (c.kind === "Slow") return pending();
    if (c.claimGen === 1) throw Error("lost");
    return { tag: "Ready" };
  });
  client.create("a", { calls: ["Slow", "Read"] });
  client.start();
  await turn();
  await tick(200);
  assert.equal(state(), "Done");
  assert.deepEqual(calls, ["Slow1", "Read1", "Read2"]);
});

test("a pending call does not mask an alarm", async t => {
  const { client, state, tick } = drive(t, pending);
  client.create("a", { calls: ["Slow"], alarm: 30 });
  client.start();
  await turn();
  await tick(29);
  assert.equal(state(), "Waiting");
  await tick(1);
  assert.equal(state(), "Expired");
});

test("a reply can start more work while a sibling remains outstanding", async t => {
  const sent: string[] = [];
  const { client, state } = drive(t, async c => {
    sent.push(c.kind);
    if (c.kind === "Slow") return pending();
    return { tag: "Ready" };
  });
  client.create("a", { calls: ["Slow", "Fast"] });
  client.start();
  await turn();
  assert.deepEqual(sent, ["Slow", "Fast", "Next"]);
  assert.equal(state(), "Done");
});

test("a failed scan and a failed claim retry on a bounded timer without new input", async t => {
  class Flaky extends SqliteGammaStore {
    scans = 0;
    claims = 0;
    override listActiveInstanceIds(machine?: string) {
      if (++this.scans === 1) throw Error("scan");
      return super.listActiveInstanceIds(machine);
    }
    override claimPendingOutbox(...args: Parameters<SqliteGammaStore["claimPendingOutbox"]>) {
      if (++this.claims === 1) throw Error("claim");
      return super.claimPendingOutbox(...args);
    }
  }
  const db = new Flaky({ dbPath: ":memory:", bootId: "a" });
  t.after(() => db.close());
  const { client, state, errors, tick } = drive(t, async () => ({ tag: "Saved" }), db);
  client.create("a", { calls: ["Save"] });
  client.start();
  await turn();
  assert.deepEqual(errors, ["scan"]);
  await tick(250);
  assert.deepEqual(errors, ["scan", "claim"]);
  assert.equal(db.claims, 1);
  await tick(250);
  assert.equal(state(), "Done");
  assert.equal(db.claims, 2);
});

test("a borrowed store wakes started clients only after the outer commit", async t => {
  let scans = 0;
  class Count extends SqliteGammaStore {
    override listActiveInstanceIds(name?: string) {
      scans++;
      return super.listActiveInstanceIds(name);
    }
  }
  const db = new Count({ dbPath: ":memory:", bootId: "a" });
  t.after(() => db.close());
  const calls: string[] = [];
  const { client, state } = drive(t, async c => { calls.push(c.instanceId); return { tag: "Saved" }; }, db);
  client.start();
  await turn();
  assert.throws(() => db.withTransaction(() => {
    db.createInstance(machine, "lost", { calls: ["Save"] });
    throw Error("rollback");
  }), /rollback/);
  await turn();
  assert.equal(scans, 1);
  db.withTransaction(() => {
    db.createInstance(machine, "a", { calls: ["Save"] });
    assert.deepEqual(calls, []);
  });
  await turn();
  assert.deepEqual(calls, ["a"]);
  assert.equal(state(), "Done");
});

test("an immediate retry chain yields a turn to other work", async t => {
  const chain: typeof machine = {
    ...machine,
    step(_, event, next) {
      return event.kind === "Fast::Retry" ? step("Waiting", next, ["Fast"]) : step("Done", next);
    },
  };
  let calls = 0;
  const client = createManagedMachine(chain, { db: ":memory:", externals: {} }, {
    execEmit() { assert.fail(); },
    async execSend() { return { tag: ++calls < 100 ? "Retry" : "Ready" }; },
  });
  t.after(() => client.close());
  client.create("chain", { calls: ["Fast"] });
  client.start();
  await turn();
  assert.ok(calls > 0 && calls < 100);
  for (let i = 0; i < 100 && client.get("chain")?.state.tag !== "Done"; i++) await turn();
  assert.equal(client.get("chain")?.state.tag, "Done");
  assert.equal(calls, 100);
});
