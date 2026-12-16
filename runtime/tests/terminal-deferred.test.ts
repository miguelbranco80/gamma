import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createManagedMachine, defineProtocol, SqliteGammaStore, type MachineDefinition,
} from "../src/index.ts";

// Save waits for Open. Stop ends the instance immediately. A replayed
// Save may itself finish the instance with a second item still queued.
type State = { tag: string; value: string };
type Machine = MachineDefinition<State, object>;
const move = (tag: string, value: string, entered = true, deferred = false) => ({
  nextState: { tag, value }, entered, deferred, timers: [], emits: [], outboxCmds: [], cancelledAttempts: [],
});
function queue(version: number, immediate = false): Machine {
  const wait = version === 1 ? "Waiting" : "Held";
  const end = version === 1 ? "Done" : "Closed";
  return {
    name: "Queue", version, terminalTags: new Set([end]),
    protocol: defineProtocol({
      types: {}, args: {}, context: {}, operations: {}, events: { Save: "String", Open: null, Stop: null },
      states: { 1: { Waiting: "String", Open: "String", Done: "String" },
        2: { Held: "String", Open: "String", Closed: "String" } },
    }),
    inputs: { events: new Set(["Save", "Open", "Stop"]), timers: new Set(), replies: new Set() },
    source: { file: "queue.gamma", init: 1, states: {
      [wait]: immediate
        ? { line: 2, on: { Open: 3, Stop: 4, Save: 5 }, defer: [] }
        : { line: 2, on: { Open: 3, Stop: 4 }, defer: ["Save"] },
      Open: { line: 5, on: { Save: 6, Stop: 7, Open: 8 }, defer: [] },
    } },
    init: () => move(wait, ""),
    step({ tag, value }, e) {
      if (e.kind === "Stop") return move(end, value);
      if (e.kind === "Open") return move("Open", value);
      assert.equal(e.kind, "Save");
      if (tag === wait) return immediate ? move(end, String(e.payload)) : move(tag, value, false, true);
      assert.equal(tag, "Open");
      return e.payload === "finish" ? move(end, value) : move(tag, value + String(e.payload), false);
    },
    migrate(from, s) {
      assert.equal(from, 1);
      return { ...s, tag: s.tag === "Done" ? "Closed" : s.tag === "Waiting" ? "Held" : s.tag };
    },
  };
}
const one = queue(1), two = queue(2);
const saved = (store: SqliteGammaStore) => [
  store.db.prepare("SELECT * FROM deferred_inbox ORDER BY seq").all(),
  store.db.prepare("SELECT * FROM consumed_events ORDER BY instance_id, event_id").all(),
];
function early(store: SqliteGammaStore, id: string, ...items: string[]) {
  store.createInstance(one, id, {});
  for (const payload of items) {
    const step = store.dispatchEvent(one, id, { kind: "Save", payload, eventId: payload });
    assert.equal(step.deferred, true);
  }
}

test("managed restart, same-version validation and migration retain the exact terminal history", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-deferred-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "queue.sqlite");
  const first = new SqliteGammaStore({ dbPath: db, bootId: "a" });
  early(first, "direct", "a");
  first.dispatchEvent(one, "direct", { kind: "Stop" });
  early(first, "replay", "finish", "b");
  first.dispatchEvent(one, "replay", { kind: "Open" });
  const history = saved(first);
  assert.deepEqual(history[0]!.map(r => JSON.parse(String(r.event_json)).payload), ["a", "b"]);
  first.close();
  const client = createManagedMachine(one, { db, bootId: "b", externals: {} }, {
    execEmit() { assert.fail(); }, async execSend() { return assert.fail(); },
  });
  t.after(() => client.close());
  client.start();
  await new Promise(resolve => setImmediate(resolve));
  const store = client.store;
  assert.deepEqual(store.listActiveInstanceIds(), []);
  assert.deepEqual(saved(store), history);
  store.upgrade(one);
  // Lazy migration on an ordinary dispatch, then an eager migration.
  assert.equal(store.dispatchEvent(two, "direct", { kind: "Open" }).state.tag, "Closed");
  store.upgrade(two);
  for (const id of ["direct", "replay"]) {
    assert.deepEqual(store.getState(id)?.state, { tag: "Closed", value: "" });
    assert.deepEqual(store.deriveWake(id), { kind: "Blocked" });
  }
  assert.deepEqual(saved(store), history);
});

test("a live queue must stay deliverable, and old terminal history must not come back to life", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "a" });
  t.after(() => store.close());
  early(store, "a", "archive");
  store.dispatchEvent(one, "a", { kind: "Stop" });
  early(store, "b", "first", "second");
  const before = saved(store);
  const broken: Machine[] = [
    { ...two, migrate: () => ({ tag: "Closed", value: "" }) },
    { ...two, migrate: () => ({ tag: "Held", value: "" }) },
    { ...two, source: { ...two.source!, states: { Held: { line: 1, on: {}, defer: [] } } } },
    { ...two, inputs: { ...two.inputs!, events: new Set(["Open", "Stop"]) } },
  ];
  for (const m of broken) {
    assert.throws(() => store.upgrade(m), /strand Save/);
    for (const id of ["a", "b"]) assert.equal(store.getState(id)?.schemaVer, 1);
    assert.deepEqual(saved(store), before);
  }
  assert.throws(() => store.dispatchEvent(broken[0]!, "b", { kind: "Open" }), /strand Save/);
  assert.throws(() => store.dispatchEvent(broken[1]!, "a", { kind: "Open" }), /strand Save/);
  assert.deepEqual(saved(store), before);
  store.upgrade(two);
  assert.deepEqual(saved(store), before);
  assert.deepEqual(store.dispatchEvent(two, "b", { kind: "Open" }).state, { tag: "Open", value: "firstsecond" });
  assert.equal(saved(store)[0]!.length, 1);
});

test("a new direct handler cannot overtake an earlier queued caller", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "a" });
  t.after(() => store.close());
  const direct = queue(2, true);
  const later = { kind: "Save", payload: "late", eventId: "late" };

  early(store, "queued", "first");
  const before = saved(store);
  assert.throws(() => store.upgrade(queue(1, true)), /strand Save/);
  assert.throws(() => store.upgrade(direct), /strand Save/);
  assert.throws(() => store.dispatchEvent(direct, "queued", later), /strand Save/);
  assert.equal(store.getState("queued")?.schemaVer, 1);
  assert.deepEqual(saved(store), before);

  const retry = { kind: "Save", payload: "first", eventId: "first" };
  assert.ok(store.dispatchEvent(two, "queued", retry).duplicate);
  assert.ok(store.dispatchEvent(two, "queued", later).deferred);
  assert.deepEqual(store.dispatchEvent(two, "queued", { kind: "Open" }).state, { tag: "Open", value: "firstlate" });
  assert.equal(saved(store)[0]!.length, 0);

  // A direct handler is fine on a store without queued work.
  store.createInstance(one, "empty", {});
  store.upgrade(direct);
  assert.deepEqual(store.dispatchEvent(direct, "empty", later).state, { tag: "Closed", value: "late" });
});

test("terminal history cannot excuse an invalid saved flag, payload, timer or pending command", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "a" });
  t.after(() => store.close());
  early(store, "a", "value");
  store.db.exec("UPDATE envelopes SET is_terminal=1");
  assert.throws(() => store.upgrade(one), /terminal flag|strand Save/);
  store.db.exec("UPDATE envelopes SET is_terminal=0");
  store.dispatchEvent(one, "a", { kind: "Stop" });
  store.db.exec("INSERT INTO timers(instance_id,name,due_at_ms,status) VALUES ('a','Alarm',1,'Active')");
  assert.throws(() => store.upgrade(one), /strand Alarm/);
  store.db.exec("UPDATE timers SET status='Cancelled'");
  store.db.exec("INSERT INTO outbox(instance_id,attempt_id,status,kind,payload_json,readonly,timeout_ms) VALUES ('a',1,'Pending','API.read','{}',1,1)");
  assert.throws(() => store.upgrade(two), /strand API.read/);
  assert.equal(store.db.prepare("SELECT status FROM outbox").get()?.status, "Pending");
  store.db.exec("UPDATE outbox SET status='Settled'");
  store.db.prepare("UPDATE deferred_inbox SET event_json=?").run(JSON.stringify({ kind: "Save", payload: 1 }));
  assert.throws(() => store.upgrade(one), /Invalid Save/);
  for (const channel of [{ timerId: 1 }, { attemptId: 1, claimGen: 1 }]) {
    store.db.prepare("UPDATE deferred_inbox SET event_json=?")
      .run(JSON.stringify({ kind: "Save", payload: "value", ...channel }));
    assert.throws(() => store.upgrade(one), /strand Save/);
  }
});
