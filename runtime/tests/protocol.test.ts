import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertClose, createRunner, defineProtocol, ProtocolError, RefinementError, SqliteGammaStore, type MachineDefinition,
} from "../src/index.ts";

const schema = defineProtocol({
  types: {
    Units: ["refined", "Nat", n => { if (Number(n) < 1) throw new RangeError("zero units"); }],
    Order: ["record", { name: "String", units: "Units" }],
    Change: ["variants", { Keep: null, Set: ["Option", "Order"] }],
  },
  args: { orders: ["List", "Order"] },
  context: {},
  states: { 1: { Waiting: null, Done: "String" } },
  events: { Change: "Change", Results: ["Map", "String", ["Result", "Nat", "Bool"]] },
  operations: {
    "Bank.post": { mode: "write", payload: ["record", { order: "Order" }],
      replies: { Posted: "String", TimedOut: null, UncertainCrash: null, Expired: null } },
  },
});

const order = { name: "Ann", units: 3 };

test("decode records, sums and nested containers before trusting them", () => {
  schema.arguments({ orders: [order] });
  schema.event({ kind: "Change", payload: { tag: "Set", value: { tag: "Some", value: order } } });
  schema.event({ kind: "Results", payload: [["a", { tag: "Ok", value: 1 }], ["b", { tag: "Err", value: false }]] });
  for (const invalid of [undefined, null, new Date(), { ...order, units: 1.1 }, { name: 2, units: 4 },
    { ...order, hidden: undefined }, { units: 4 }, { ...order, units: 2 ** 53 }, { ...order, units: NaN }]) {
    assert.throws(() => schema.arguments({ orders: [invalid] }), ProtocolError);
  }
  assert.throws(() => schema.arguments({ orders: [{ ...order, units: 0 }] }), /zero units/);
  assert.throws(() => schema.event({ kind: "Results", payload: [["a", { tag: "Ok", value: -1 }]] }), ProtocolError);
  assert.throws(() => schema.event({ kind: "Change", payload: { tag: "Keep", value: 1 } }), ProtocolError);
  assert.throws(() => schema.state(1, { tag: "toString" }), ProtocolError);
  assert.throws(() => schema.reply("Bank.post", { tag: "Posted" }), /Bank.post.Posted/);
  assert.throws(() => schema.reply("Bank.post", { tag: "Expired" }), /expiry/);
  assert.throws(() => schema.reply("Bank.post", { tag: "Unknown" }), ProtocolError);
  assert.throws(() => schema.command({ kind: "Bank.post", payload: { order },
    timeoutMs: 2147483648, readonly: false, attemptId: 5 }), /timeout/);
});

const machine: MachineDefinition<{ tag: string }, { orders: typeof order[] }> = {
  name: "Jobs", protocol: schema, version: 1, terminalTags: new Set(["Done"]),
  init(args, next, now) {
    return {
      entered: true, nextState: { tag: "Waiting" }, timers: [], emits: [], cancelledAttempts: [],
      outboxCmds: args.orders.map(order => ({
        kind: "Bank.post", payload: { order }, attemptId: next(), timeoutMs: 100, readonly: false, safeUntilMs: now + 60000,
      })),
    };
  },
  step() { return assert.fail("malformed reply reached a handler"); },
};

test("an invalid persisted sibling cannot move either claim out of Pending", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  let sent = 0;
  const client = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend() { sent++; return { tag: "Posted", value: "receipt" }; },
  });
  client.create("a", { orders: [order, { name: "Bob", units: 7 }] });
  store.db.prepare("UPDATE outbox SET payload_json=? WHERE attempt_id=2")
    .run(JSON.stringify({ order: { name: "Bob", units: "7" } }));
  assert.throws(() => store.upgrade(machine), /Bank.post.order.units/);
  await assert.rejects(client.pump("a"), /Bank.post.order.units/);
  assert.equal(sent, 0);
  const rows = store.db.prepare("SELECT * FROM outbox").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.claim_gen === 0 && r.status === "Pending"));
});

test("invalid saved outbox counters block the whole group before delivery", async t => {
  for (const [field, value] of [
    ["attempt_id", -1], ["attempt_id", 0], ["attempt_id", 2.5], ["claim_gen", -1], ["claim_gen", 1.5],
  ] as const) {
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
    t.after(() => store.close());
    const client = createRunner(machine, store, {
      execEmit() { assert.fail(); },
      async execSend() { return assert.fail("sent a claim despite an invalid counter"); },
    });
    client.create("a", { orders: [order, order] });
    store.db.prepare("UPDATE outbox SET " + field + "=? WHERE attempt_id=2").run(value);
    const rows = () => store.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    const pending = rows();
    assert.throws(() => store.upgrade(machine), ProtocolError);
    await assert.rejects(client.pump("a"), ProtocolError);
    assert.deepEqual(rows(), pending);
  }
});

test("recovery requires a positive generation and a valid next attempt", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  t.after(() => store.close());
  store.createInstance(machine, "a", { orders: [order] });
  const change = store.db.prepare("UPDATE envelopes SET next_attempt_id=?");
  for (const bad of [-1, 0, 1.5, 1]) {
    change.run(bad);
    assert.throws(() => store.upgrade(machine), /envelopes.next_attempt_id/);
    assert.throws(() => store.claimPendingOutbox("a", 0), /envelopes.next_attempt_id/);
    assert.throws(() => store.dispatchEvent(machine, "a", { kind: "Change", payload: { tag: "Keep" } }),
      /envelopes.next_attempt_id/);
  }
  change.run(2);
  store.upgrade(machine);
  assert.deepEqual(store.claimPendingOutbox("a", 0).map(c => [c.attemptId, c.claimGen]), [[1, 1]]);
  store.db.exec("UPDATE outbox SET claim_gen=0, boot_id='old'");
  assert.throws(() => store.upgrade(machine), /outbox.claim_gen/);
  assert.throws(() => store.findAbandonedDispatched("a", 0), /outbox.claim_gen/);
  const reply = { kind: "Bank.post::Posted", payload: "ok", attemptId: 1, claimGen: 0 };
  assert.throws(() => store.dispatchEvent(machine, "a", reply), /outbox.claim_gen/);
  assert.ok(store.dispatchEvent(machine, "a", { ...reply, claimGen: 1 }).duplicate);
  change.run(1);
  assert.throws(() => store.findAbandonedDispatched("a", 0), /envelopes.next_attempt_id/);
  change.run(2);
  store.db.exec("UPDATE outbox SET claim_gen=1");
  assert.equal(store.findAbandonedDispatched("a", 0).length, 1);
});

test("a bad reply preserves the dispatched claim and a corrupt frame fails a read", async t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  const client = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend() { return { tag: "Posted", value: 123 }; },
  });
  client.create("a", { orders: [order] });
  await assert.rejects(client.pump("a"), /Bank.post.Posted/);
  assert.throws(() => client.dispatch("a", {
    kind: "Bank.post::Posted", payload: false, attemptId: 1, claimGen: 1,
  }), /Bank.post::Posted/);
  assert.equal(client.getState("a")?.state.tag, "Waiting");
  assert.equal(store.db.prepare("SELECT status FROM outbox").get()?.status, "Dispatched");
  store.db.prepare("UPDATE envelopes SET state_json=?").run('{"tag":"Done","value":1}');
  assert.throws(() => client.getState("a"), /state v1.Done/);
});

test("contract uses the original context at commit, upgrade, dispatch and reply", async t => {
  const protocol = defineProtocol({
    types: {}, args: { target: "String", sent: "String" }, context: { target: "String" },
    states: { 1: { Waiting: null, Done: null } }, events: {},
    operations: {
      "Index.save": { mode: "write", payload: ["record", { path: "String" }], replies: { Saved: "String" } },
    },
    rules: [
      { name: "path", line: 12, operation: "Index.save",
        test: (context, request) => (context as { target: string }).target === (request as { path: string }).path },
      { name: "same_file", line: 13, operation: "Index.save", reply: "Saved",
        test: (_, request, value) => (request as { path: string }).path === value },
    ],
  });
  const m: MachineDefinition<{ tag: string }, { target: string; sent: string }> = {
    name: "Save", protocol, version: 1, terminalTags: new Set(["Done"]),
    extractContext: args => ({ target: args.target }),
    init: (args, next) => ({
      entered: true, nextState: { tag: "Waiting" }, timers: [], emits: [], cancelledAttempts: [],
      outboxCmds: [{ attemptId: next(), kind: "Index.save", readonly: false, timeoutMs: 10, payload: { path: args.sent } }],
    }),
    step: () => ({ entered: true, nextState: { tag: "Done" }, timers: [], emits: [], cancelledAttempts: [], outboxCmds: [] }),
  };
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  t.after(() => store.close());
  let dispatches = 0;
  const client = createRunner(m, store, {
    execEmit: () => assert.fail(),
    execSend: async () => { dispatches++; return { tag: "Saved", value: "b" }; },
  });
  const mismatch = /Contract path failed on Index.save at line 12/;
  assert.throws(() => client.create("job", { target: "a", sent: "b" }), mismatch);
  assert.equal(store.db.prepare("SELECT 1 FROM envelopes").get(), undefined);
  client.create("job", { target: "a", sent: "a" });
  const replace = store.db.prepare("UPDATE outbox SET payload_json = ?");
  replace.run('{"path":"b"}');
  assert.throws(() => store.upgrade(m), mismatch);
  await assert.rejects(client.pump("job"), mismatch);
  assert.equal(dispatches, 0);
  replace.run('{"path":"a"}');
  await assert.rejects(client.pump("job"), /Contract same_file failed on Index.save::Saved at line 13/);
  assert.equal(dispatches, 1);
  assert.equal(store.db.prepare("SELECT status FROM outbox").get()?.status, "Dispatched");
  assert.equal(client.getState("job")!.state.tag, "Waiting");
  const saved = { kind: "Index.save::Saved", payload: "a", attemptId: 1, claimGen: 1 };
  assert.equal(client.dispatch("job", saved).state.tag, "Done");
  assert.equal(client.dispatch("job", { ...saved, payload: "b" }).accepted, false);
});

test("a command must carry a cutoff exactly when the interface declares expiry", () => {
  const cmd = { kind: "Bank.post", payload: { order }, timeoutMs: 1000, readonly: false, attemptId: 1 };
  schema.command({ ...cmd, safeUntilMs: 0 });
  assert.throws(() => schema.command(cmd), /Bank.post.safe_until/);
  const without = defineProtocol({
    types: {}, args: {}, context: {}, events: {}, states: {},
    operations: { "API.read": { mode: "read", payload: ["record", {}], replies: { TimedOut: null } } },
  });
  const read = { ...cmd, kind: "API.read", readonly: true, payload: {} };
  without.command(read);
  assert.throws(() => without.command({ ...read, safeUntilMs: 0 }), /API.read.safe_until/);
});

test("a missing stored cutoff blocks a whole claim group, even after the original deadline", async t => {
  let now = 145;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "reader", nowMs: () => now });
  t.after(() => store.close());
  let sends = 0;
  const worker = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    async execSend() { sends++; return { tag: "Posted", value: "receipt" }; },
  });
  worker.create("a", { orders: [order, { name: "Bob", units: 7 }] });
  now += 60001;
  assert.equal(store.db.prepare("UPDATE outbox SET safe_until_ms=NULL WHERE attempt_id=2").run().changes, 1);
  assert.throws(() => store.upgrade(machine), /Bank.post.safe_until/);
  await assert.rejects(worker.pump("a"), /Bank.post.safe_until/);
  assert.equal(sends, 0);
  const rows = store.db.prepare("SELECT claim_gen, status FROM outbox").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.claim_gen === 0 && r.status === "Pending"));
});

test("a release needs the subject of this exact claim", () => {
  const event = { kind: "Work.run.left::Finished", attemptId: 2, claimGen: 3 };
  const claim = { kind: "Work.run.left", attemptId: 2, claimGen: 3, payload: { target: "a" } };
  for (const id of ["a", 0, 2, false]) {
    assertClose(event, { ...claim, payload: { target: id } }, { id }, "id", "target");
  }
  for (const request of [undefined, { ...claim, kind: "Work.run.right" }, { ...claim, attemptId: 1 },
    { ...claim, claimGen: 1 }, { ...claim, payload: { target: "b" } }, { ...claim, payload: {} }]) {
    assert.throws(() => assertClose(event, request, { id: "a" }, "id", "target"), ProtocolError);
  }
  for (const id of [undefined, null, 1.25, 2 ** 53, {}, ["a"]]) {
    assert.throws(() => assertClose(event, { ...claim, payload: { target: id } }, { id }, "id", "target"), ProtocolError);
  }
  assert.throws(() => assertClose(event, { ...claim, payload: {} }, {}, "id", "target"), ProtocolError);
});

test("reordered record fields keep the first refinement message, list order and original value", () => {
  const item = { limit: 5, code: "P" };
  const input = { owner: "S", items: [item, item, { limit: 4, code: "B" }] };
  const label = { code: "P", limit: 5 };
  const copy = { items: [label, label, { code: "B", limit: 4 }], owner: "S" };
  const failure = (value: unknown) => new RefinementError("Permit", "allowed", value);
  const first = failure(input);
  assert.equal(first.message, failure(copy).message);
  assert.equal(first.message, "Refinement check failed for Permit (where allowed): received " + JSON.stringify(copy));
  assert.notEqual(first.message, failure({ ...input, items: input.items.toReversed() }).message);
  assert.equal(first.value, input);
  assert.deepEqual(Object.keys(input), ["owner", "items"]);
  assert.deepEqual(Object.keys(item), ["limit", "code"]);
  assert.equal(failure(0).message, "Refinement check failed for Permit (where allowed): received 0");
});
