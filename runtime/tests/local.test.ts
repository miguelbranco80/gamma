import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SqliteGammaStore, type MachineDefinition, type StepResult, type LocalTransfer, type WriterInput,
} from "../src/index.ts";

type State = { tag: string; owner?: string; tail?: string };
const port = { operation: "Items.store", reply: "Items.store::Stored", signature: "String -> String" };
const step = (nextState: State, ...transfers: LocalTransfer[]): StepResult<State> => ({
  nextState, transfers, entered: true, emits: [], timers: [], cancelledAttempts: [], outboxCmds: [],
});
const task: MachineDefinition<State, string> = {
  name: "Task", version: 1, terminalTags: new Set(["Done"]),
  local: { ...port, role: "task" },
  init(owner, alloc) {
    return step({ tag: "Waiting", owner }, { kind: "call", operation: port.operation, subject: owner, attemptId: alloc() });
  },
  step(s, e) {
    if (e.kind === "Drop") return step({ tag: "Done" });
    assert.equal(e.kind, port.reply);
    assert.equal(e.payload, s.owner + "/ok");
    return step({ tag: "Done", owner: s.owner });
  },
};
const writer: MachineDefinition<State, WriterInput<string>> = {
  name: "Writer", version: 1, terminalTags: new Set(["Empty"]),
  local: { ...port, role: "writer" },
  init({ head, tail }) {
    return step({ tag: "Active", owner: head, ...(tail.tag === "Some" ? { tail: tail.value } : {}) });
  },
  step(s, e) {
    const next = s.tail && e.kind !== "Drop" ? { tag: "Active", owner: s.tail } : { tag: "Empty" };
    const answer: LocalTransfer = {
      kind: "reply", operation: port.operation, subject: e.kind === "Wrong" ? s.tail : s.owner, value: e.payload,
    };
    return e.kind === "Double" ? step(next, answer, answer) : step(next, answer);
  },
};

test("only a verified prefix advances callers and the Writer, atomically across restart", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-calls-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const dbPath = join(dir, "state.sqlite");
  const connect = (bootId: string) => {
    const store = new SqliteGammaStore({ dbPath, bootId });
    const queue = store.linkWriter(task, writer, (subject, evidence) => evidence === subject + "/ok");
    return { store, queue };
  };
  const a = connect("a");
  let batch: string;
  try {
    for (const id of ["B", "A", "C"]) a.store.createInstance(task, id, id);
    assert.throws(() => a.store.dispatchEvent(task, "B", { kind: port.reply, payload: "B/ok" }), /bound Writer/);
    assert.throws(() => a.store.dispatchEvent(task, "B", { kind: "Drop" }), /unresolved/);
    assert.throws(() => a.store.withTransaction(() => {
      assert.ok(a.queue.flush());
      throw new Error("rollback flush");
    }), /rollback flush/);
    assert.deepEqual(a.store.listActiveInstanceIds("Writer"), []);
    batch = a.queue.flush()!;
    assert.equal(a.queue.flush(), null);
    assert.deepEqual(a.store.getState(batch)?.state, { tag: "Active", owner: "B", tail: "A" });
    function deliver(kind: string, payload: string) {
      return a.store.dispatchEvent(writer, batch, { kind, payload });
    }
    assert.throws(() => deliver("Wrong", "A/ok"), /original batch head/);
    assert.throws(() => deliver("Answer", "A/ok"), /Unconfirmed/);
    assert.throws(() => deliver("Double", "B/ok"), /one local transfer/);
    // This failure occurs *after* B was resumed inside a nested savepoint.
    assert.throws(() => deliver("Drop", "B/ok"), /remaining calls/);
    assert.equal(a.store.getState("B")?.state.tag, "Waiting");
    assert.equal(a.store.getState(batch)?.version, 1);
    assert.equal(deliver("Answer", "B/ok").state.owner, "A");
    assert.equal(a.store.getState("B")?.state.tag, "Done");
    assert.equal(a.store.getState("A")?.state.tag, "Waiting");
  } finally { a.store.close(); }
  const upgrade = new SqliteGammaStore({ dbPath, bootId: "incompatible" });
  try {
    const changed = { ...port, operation: "Items.rename" };
    assert.throws(() => upgrade.linkWriter(
      { ...task, local: { ...changed, role: "task" } },
      { ...writer, local: { ...changed, role: "writer" } },
      () => true,
    ), /outstanding local calls/);
  } finally { upgrade.close(); }
  const b = connect("b");
  try {
    assert.equal(b.queue.flush(), null);
    const confirm = (payload: string) => b.store.dispatchEvent(writer, batch, { kind: "Answer", payload });
    assert.throws(() => confirm("B/ok"), /Unconfirmed/);
    assert.equal(confirm("A/ok").state.tag, "Empty");
    assert.equal(b.store.getState("A")?.state.tag, "Done");
    const next = b.queue.flush()!;
    assert.notEqual(next, batch);
    assert.equal(b.store.dispatchEvent(writer, next, { kind: "Answer", payload: "C/ok" }).state.tag, "Empty");
    assert.deepEqual(b.store.listActiveInstanceIds(), []);
    assert.equal(b.queue.flush(), null);
  } finally { b.store.close(); }
});

test("mismatched or missing bindings fail before accepting work", t => {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "boot" });
  t.after(() => store.close());
  assert.throws(() => store.createInstance(task, "A", "A"), /Missing local Writer/);
  assert.equal(store.getState("A"), null);
  const other = { ...writer, local: { ...writer.local!, signature: "String -> Int" } };
  assert.throws(() => store.linkWriter(task, other, () => true), /same local interface/);
});

test("an orphaned assignment or Writer blocks startup before a call can be stranded", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-orphan-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  for (const assigned of [true, false]) {
    const dbPath = join(dir, String(assigned) + ".sqlite");
    const setup = new SqliteGammaStore({ dbPath, bootId: "original" });
    const queue = setup.linkWriter(task, writer, () => true);
    setup.createInstance(task, "one", "one");
    if (assigned) assert.ok(queue.flush());
    setup.db.prepare("UPDATE local_calls SET batch = ?").run(assigned ? null : "missing");
    setup.close();
    const restart = new SqliteGammaStore({ dbPath, bootId: "new" });
    try {
      assert.throws(() => restart.linkWriter(task, writer, () => true), /active Writer/);
    } finally { restart.close(); }
  }
});

test("the Writer rechecks each caller before assigning and answering its request", t => {
  const store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "verify", verifyContext(id, ctx) {
      return id !== "A" || (ctx as { owner: string }).owner === "A";
    },
  });
  t.after(() => store.close());
  const checked = { ...task, extractContext: (owner: string) => ({ owner }) };
  const queue = store.linkWriter(checked, writer, (subject, evidence) => evidence === subject + "/ok");
  const change = (owner: string) => store.db.prepare("UPDATE envelopes SET context_json=? WHERE id='A'")
    .run(JSON.stringify({ owner }));
  store.createInstance(checked, "A", "A");
  change("B");
  assert.throws(() => queue.flush(), /Unverified instance context/);
  assert.deepEqual(store.listActiveInstanceIds("Writer"), []);
  change("A");
  const batch = queue.flush()!;
  const answer = () => store.dispatchEvent(writer, batch, { kind: "Answer", payload: "A/ok" });
  change("B");
  assert.throws(answer, /Unverified instance context/);
  assert.equal(store.getState(batch)?.version, 1);
  assert.equal(store.getState("A")?.state.tag, "Waiting");
  change("A");
  assert.equal(answer().state.tag, "Empty");
  assert.equal(store.getState("A")?.state.tag, "Done");
});
