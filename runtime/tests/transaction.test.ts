import { test } from "node:test";
import assert from "node:assert/strict";
import { ArithmeticError, createManagedMachine, createRunner, SqliteGammaStore, type MachineDefinition } from "../src/index.ts";

const example: MachineDefinition<{ tag: string; value: { n: number } }, number> = {
  name: "Example",
  version: 1,
  terminalTags: new Set(),
  init(n, next) {
    return {
      entered: true, nextState: { tag: "Ready", value: { n } }, emits: [],
      timers: [], cancelledAttempts: [],
      outboxCmds: [{ kind: "Work.run", payload: { n }, attemptId: next(), readonly: false, timeoutMs: 10 }],
    };
  },
  step() { throw new Error("not used"); },
};

test("an outer failure rolls back every nested envelope, command and notification", t => {
  const seen: string[] = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot", onTrace: s => seen.push(s.instanceId!) });
  t.after(() => store.close());
  assert.throws(() => store.withTransaction(() => {
    store.createInstance(example, "a", 10);
    store.createInstance(example, "b", 20);
    assert.deepEqual(seen, []);
    throw new Error("rollback");
  }), /rollback/);
  for (const table of ["envelopes", "machine_owners", "outbox"]) {
    assert.equal(store.db.prepare("SELECT * FROM " + table).all().length, 0);
  }
  assert.deepEqual(seen, []);
  store.withTransaction(() => {
    store.createInstance(example, "a", 10);
    assert.throws(() => store.withTransaction(() => {
      store.createInstance(example, "b", 20);
      throw new Error("discard inner work");
    }), /discard inner/);
    store.createInstance(example, "c", 30);
  });
  assert.deepEqual(seen, ["a", "c"]);
  assert.deepEqual(store.listActiveInstanceIds(), ["a", "c"]);
});

const notices: typeof example = {
  ...example,
  init(n, next, now, ctx) {
    return { ...example.init(n, next, now, ctx), emits: [{ kind: "Opened", payload: { n } }] };
  },
  step(state, event) {
    return {
      entered: false, nextState: state, outboxCmds: [], timers: [], cancelledAttempts: [],
      emits: [{ kind: event.kind, payload: state.value }],
    };
  },
};

test("both pump methods refuse a surrounding transaction before touching a new or a committed claim", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot", nowMs: () => 0 });
  t.after(() => store.close());
  const calls: unknown[] = [];
  const runner = createRunner(notices, store, {
    execEmit(c) { calls.push([c.kind, store.db.isTransaction]); },
    async execSend(c) { calls.push([c.kind, c.attemptId, store.db.isTransaction]); return { tag: "Done" }; },
  });
  for (const pump of [runner.pump, runner.pumpUntilQuiescent]) {
    // Returning a promise is already illegal. Checking its type after
    // starting the worker would let a provider observe a rolled-back row.
    assert.throws(() => store.withTransaction(() => {
      runner.create("job", 1);
      return pump("job");
    }), /Pump after commit/);
    assert.equal(store.getState("job"), null);
    assert.deepEqual(calls, []);
  }
  runner.create("job", 1);
  store.withTransaction(() => {
    for (const pump of [runner.pump, runner.pumpUntilQuiescent])
      assert.throws(() => pump("job"), /Pump after commit/);
  });
  assert.deepEqual(calls, [["Opened", false]]);
  assert.equal((await runner.pump("job")).intentsDispatched, 1);
  assert.deepEqual(calls, [["Opened", false], ["Work.run", 1, false], ["Work.run::Done", false]]);
});

test("nested notifications belong to the outer commit and each savepoint owns its own suffix", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  const seen: unknown[] = [];
  const run = createRunner(notices, store, {
    execEmit(c) { seen.push([c.kind, c.payload, store.db.isTransaction]); },
    async execSend() { throw Error("unexpected handoff"); },
  });
  assert.throws(() => store.withTransaction(() => {
    run.create("a", 9);
    run.dispatch("a", { kind: "Discarded" });
    throw Error("rollback");
  }), /rollback/);
  assert.deepEqual(seen, []);
  store.withTransaction(() => {
    const a = run.create("a", 1);
    (a.emits[0]!.payload as { n: number }).n = 999;
    assert.throws(() => store.withTransaction(() => {
      run.dispatch("a", { kind: "Dropped" });
      run.create("b", 2);
      throw Error("inner rollback");
    }), /inner rollback/);
    store.withTransaction(() => run.dispatch("a", { kind: "Kept" }));
    run.create("c", 3);
    assert.deepEqual(seen, []);
  });
  assert.deepEqual(seen, [["Opened", { n: 1 }, false], ["Kept", { n: 1 }, false], ["Opened", { n: 3 }, false]]);
  assert.deepEqual(store.listActiveInstanceIds(), ["a", "c"]);
});

test("a post-commit notification can reenter or fail without replaying or suppressing siblings", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  const seen: number[] = [];
  const run = createRunner(notices, store, {
    execEmit(c) {
      const { n } = c.payload as { n: number };
      seen.push(n);
      if (n === 1) {
        store.withTransaction(() => { run.create("c", 3); });
        throw Error("offline");
      }
    },
    async execSend() { throw Error("unexpected handoff"); },
  });
  assert.throws(() => store.withTransaction(() => {
    run.create("a", 1);
    run.create("b", 2);
  }), (error: unknown) => error instanceof AggregateError && /committed/.test(error.message) &&
    error.errors.length === 1 && error.errors[0].message === "offline");
  store.withTransaction(() => {});
  assert.deepEqual(seen, [1, 3, 2]);
  assert.deepEqual(store.listActiveInstanceIds(), ["a", "b", "c"]);
});

test("a throwing trace hook sees a detached copy only after commit", t => {
  const seen: unknown[] = [];
  const store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "boot",
    onTrace(s) {
      seen.push(store.db.isTransaction);
      (s.stateValue as { n: number }).n = 99;
      throw new Error("offline");
    },
    onTraceError(e) { seen.push((e as Error).message); throw e; },
  });
  t.after(() => store.close());
  const acc = store.createInstance(example, "a", 10);
  assert.deepEqual(seen, [false, "offline"]);
  assert.equal(acc.state.value.n, 10);
  assert.deepEqual(store.getState("a")?.state, acc.state);
});

test("a pump cannot claim another machine's work in a shared store", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  store.createInstance(example, "a", 10);
  const other = { ...example, name: "Other" };
  store.createInstance(other, "b", 20);
  assert.deepEqual(store.listActiveInstanceIds("Example"), ["a"]);
  assert.deepEqual(store.listActiveInstanceIds("Other"), ["b"]);
  const runner = createRunner(other, store, { execEmit() { assert.fail(); }, async execSend() { return assert.fail(); } });
  await assert.rejects(runner.pump("a"), /different machine/);
  assert.throws(() => runner.dispatch("a", { kind: "Fail" }), /different machine/);
  assert.equal(store.claimPendingOutbox("a", 1).length, 1);
});

test("an uncooperative adapter cannot extend the deadline or answer twice", { timeout: 3000 }, async t => {
  const events: string[] = [];
  const machine: typeof example = {
    ...example,
    step(state, event) {
      events.push(event.kind);
      return { nextState: state, entered: false, outboxCmds: [], timers: [], emits: [], cancelledAttempts: [] };
    },
  };
  let late: (r: { tag: string }) => void = () => assert.fail();
  const client = createManagedMachine(machine, { db: ":memory:", externals: {} }, {
    execEmit() { assert.fail(); },
    execSend() { return new Promise(resolve => { late = resolve; }); },
  });
  t.after(() => client.close());
  client.create("a", 1);
  await client.runner.pump("a");
  assert.deepEqual(events, ["Work.run::TimedOut"]);
  late({ tag: "Success" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["Work.run::TimedOut"]);
});

test("eager upgrades preserve the entire store when one pending delivery is stranded", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  for (const id of ["a", "b"]) store.createInstance(example, id, 1);
  store.db.exec(`
    INSERT INTO timers(instance_id, name, due_at_ms, status) VALUES ('b', 'Alarm', 22, 'Active');
    INSERT INTO deferred_inbox(instance_id, event_json) VALUES ('b', '{"kind":"Later"}');
  `);
  const next: typeof example = {
    ...example, version: 2,
    migrate(version, state) {
      assert.equal(version, 1);
      return { ...state, tag: "Revised" };
    },
  };
  const inputs = { events: new Set(["Later"]), timers: new Set(["Alarm"]), replies: new Set(["Work.run::Ok"]) };
  for (const [channel, lost] of [["events", /Later/], ["timers", /Alarm/], ["replies", /Work.run/]] as const) {
    assert.throws(() => store.upgrade({ ...next, inputs: { ...inputs, [channel]: new Set() } }), lost);
    for (const id of ["a", "b"]) assert.equal(store.getState(id)?.schemaVer, 1);
  }
  assert.throws(() => store.upgrade({ ...next, inputs, terminalTags: new Set(["Revised"]) }), /strand/);
  store.upgrade({ ...next, inputs });
  for (const id of ["a", "b"]) {
    assert.equal(store.getState(id)?.schemaVer, 2);
    assert.equal(store.getState(id)?.state.tag, "Revised");
  }
  assert.throws(() => store.upgrade(example), /older machine/);
  assert.equal(store.findDueTimers("b", 22).length, 1);
  assert.equal(store.claimPendingOutbox("b", 22).length, 1);
});

test("a legacy public event cannot bypass a colliding timer deadline", t => {
  let now = 10;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => now });
  t.after(() => store.close());
  const machine: typeof example = {
    ...example, terminalTags: new Set(["Done"]),
    inputs: { events: new Set(["Expired"]), timers: new Set(["Expired"]), replies: new Set() },
    init(n) {
      return { entered: true, nextState: { tag: "Waiting", value: { n } }, outboxCmds: [],
        timers: [{ name: "Expired", delayMs: 3600000 }], emits: [], cancelledAttempts: [] };
    },
    step(state) {
      return { entered: true, nextState: { tag: "Done", value: state.value },
        timers: [], outboxCmds: [], emits: [], cancelledAttempts: [] };
    },
  };
  store.createInstance(machine, "one", 1);
  assert.throws(() => store.dispatchEvent(machine, "one", { kind: "Expired" }), /Invalid input channel/);
  assert.equal(store.getState("one")?.state.tag, "Waiting");
  now += 3600000;
  const timer = store.findDueTimers("one", now)[0]!;
  assert.equal(store.dispatchEvent(machine, "one", { kind: "Expired", timerId: timer.timerId }).state.tag, "Done");
});

test("a trace keeps the decision clock when its callback runs after the outer transaction", t => {
  let now = 17;
  const readings: Array<number | undefined> = [];
  const store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "clock", nowMs: () => now,
    onTrace(s) { readings.push(s.nowMs); },
  });
  t.after(() => store.close());
  store.withTransaction(() => {
    store.createInstance(example, "a", 1);
    now = 27;
    store.createInstance(example, "b", 2);
    now = 37;
    assert.deepEqual(readings, []);
  });
  assert.deepEqual(readings, [17, 27]);
});

test("request and revision counters stop before SQLite can commit an unreadable envelope", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  const max = Number.MAX_SAFE_INTEGER;
  const m: typeof example = { ...example, step(state, e, next) {
    const n = state.value.n + 1;
    const commands = e.kind === "Finish" ? 0 : e.kind === "Pair" ? 2 : 1;
    return {
      entered: true, nextState: { tag: "Ready", value: { n } }, emits: [], timers: [], cancelledAttempts: [],
      outboxCmds: Array.from({ length: commands }, () =>
        ({ kind: "Work.run", payload: { n }, attemptId: next(), readonly: false, timeoutMs: 10 })),
    };
  }};
  const state = (id: string) => store.db.prepare(
    "SELECT ver,next_attempt_id,state_json FROM envelopes WHERE id=?").get(id);
  const rows = (id: string) => store.db.prepare(
    "SELECT attempt_id,status FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id);
  for (const id of ["attempt","version"]) {
    store.createInstance(m,id,0);
    // Jump directly to the last representable pair of consecutive ids.
    store.db.prepare("UPDATE envelopes SET next_attempt_id=?, ver=? WHERE id=?")
      .run(id === "attempt" ? max - 1 : 2, id === "version" ? max - 1 : 1, id);
    if (id === "attempt") {
      const before = state(id), pending = rows(id);
      assert.throws(() => store.dispatchEvent(m,id,{kind:"Pair"}), ArithmeticError);
      assert.deepEqual(state(id),before);
      assert.deepEqual(rows(id),pending);
    }
    store.dispatchEvent(m,id,{kind:"Next"});
    const before = state(id), pending = rows(id);
    assert.equal(id === "attempt" ? before?.next_attempt_id : before?.ver,max);
    assert.equal(pending.at(-1)?.status,"Pending");
    assert.throws(() => store.dispatchEvent(m,id,{kind:"Next",eventId:"last"}),ArithmeticError);
    assert.deepEqual(state(id),before);
    assert.deepEqual(rows(id),pending);
    assert.equal(store.db.prepare("SELECT * FROM consumed_events WHERE instance_id=?").all(id).length,0);
    if (id === "attempt") assert.ok(store.dispatchEvent(m,id,{kind:"Finish",eventId:"last"}).accepted);
  }
});
