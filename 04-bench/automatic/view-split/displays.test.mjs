// Challenge the weaker structural relation directly. Neither the expected
// answers below nor the SQLite observations supply a premise to Rust.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../../compiler/bin/model/load.mjs";
import { ContractError, createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { fixture, gamma } from "../choice-cases.mjs";

function file(t, source) {
  const { file } = fixture(t, source);
  const check = spawnSync(gamma, ["check", file], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return file;
}

function plan(before, after, ok, strict = false) {
  const run = spawnSync(gamma, [strict ? "__projected-plan" : "__display-plan", before, after],
    { encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(run.error);
  assert.equal(run.status, ok ? 0 : 2, run.stderr || "Unexpected proof for " + after);
  return ok ? JSON.parse(run.stdout) : run.stderr.trim();
}

const desk = `module Desk
version 1
type Ticket { reference: String, private_note: String }
type Label { display: String, finished: Bool }
event { Confirm { reference: String, private_note: String } }
external Ledger { emit closed(reference: String) }
states v1 { Waiting terminal Returned(Ticket) terminal Expired }
machine Desk uses Ledger {
  init() => enter Waiting
  state Waiting after 5s => Elapsed {
    on Confirm(c) => {
      emit Ledger.closed(c.reference)
      enter Returned(Ticket { reference: c.reference, private_note: c.private_note })
    }
    on Elapsed => enter Expired
  }
}
view v1 -> String {
  Waiting => "pending"
  Returned(t) => t.reference
  Expired => "expired"
}
view v2 -> Label {
  Waiting => Label { display: "", finished: false }
  Returned(t) => Label { display: t.reference, finished: true }
  Expired => Label { display: "", finished: true }
}
contract { enforce nonempty on Ledger.closed(sent) => sent != "" }`;

const archive = desk.replace("private_note: c.private_note", 'private_note: "archive"');

async function observe(path, adapt = x => x) {
  const { bindings: { createDesk, deskViews }, digest } = await compile(gamma, path);
  const delivered = [];
  const client = createDesk({ db: ":memory:", nowMs: () => 0,
    externals: { Ledger: { closed(message) { delivered.push(adapt(message)); } } } });
  const id = "job";
  try {
    client.create(id, {});
    const initial = client.get(id);
    assert.deepEqual(initial.wake, { kind: "DueAt", dueAtMs: 5000, timerName: "Elapsed" });
    const send = reference => client.confirm(id, { reference, privateNote: "box 7" }, { eventId: "same" });
    assert.throws(() => send(""), ContractError);
    assert.deepEqual(client.get(id), initial);
    assert.deepEqual(delivered, []);
    const { state, emits, accepted } = send("417");
    assert(accepted);
    const duplicate = send("different");
    assert(duplicate.duplicate);
    const row = client.store.db.prepare("SELECT state_json, is_terminal FROM envelopes WHERE id=?").get(id);
    for (const raw of [duplicate.state, client.get(id).state, client.runner.getState(id).state, JSON.parse(row.state_json)])
      assert.deepEqual(raw, state);
    assert.deepEqual(client.store.listActiveInstanceIds(), []);
    const shown = state => [deskViews.v1(state), deskViews.v2(state)];
    return { digest, state, observed: { first: shown(initial.state), last: shown(state),
      done: row.is_terminal, emits, delivered, wake: client.get(id).wake } };
  } finally { await client.close(); }
}

test("the receipt stays on screen while both the acknowledgment and SQLite reveal a changed note", async t => {
  const a = file(t, desk), b = file(t, archive);
  const proof = plan(a, b, true);
  assert.deepEqual(proof.omitted, ["Returned.private_note"]);
  assert.equal(plan(b, a, true).common, proof.common);
  assert.equal(plan(a, b, false, true), "Unequal projected programs");
  const before = await observe(a), after = await observe(b);
  assert.equal(hash(proof.before), before.digest);
  assert.equal(hash(proof.after), after.digest);
  assert.equal(before.state.value.privateNote, "box 7");
  assert.equal(after.state.value.privateNote, "archive");
  const expected = {
    first: ["pending", { display: "", finished: false }], last: ["417", { display: "417", finished: true }],
    done: 1, emits: [{ kind: "Ledger.closed", payload: { reference: "417" } }],
    delivered: [{ reference: "417" }], wake: { kind: "Blocked" },
  };
  for (const run of [before, after]) assert.deepEqual(run.observed, expected);
  // An adapter can still drop or rewrite the message after commit.
  const altered = await observe(b, () => ({ reference: "wrong" }));
  assert.deepEqual(altered.observed.emits, expected.emits);
  assert.notDeepEqual(altered.observed.delivered, expected.delivered);
});

test("private means unread by every arm, including eager arguments and whole-record uses", t => {
  const otherView = body => x => x.replace("display: t.reference", "display: " + body);
  for (const expose of [
    otherView("t.private_note"),
    x => otherView("keep(t.reference, t.private_note)")(x)
      .replace("event {", "fn keep(a: String, b: String) -> String { a }\nevent {"),
    x => otherView("format(t)")(x).replace("event {", "fn format(v: Ticket) -> String { v.private_note }\nevent {"),
  ]) plan(file(t, expose(desk)), file(t, expose(archive)), false);
  const a = file(t, desk);
  for (const [from, to] of [
    ["after 5s", "after 6s"],
    ["Ledger.closed(c.reference)", "Ledger.closed(c.private_note)"],
    ['sent != ""', 'sent == ""'],
    ["on Elapsed => enter Expired", "on Elapsed => stay Waiting"],
    ["reference: c.reference", "reference: c.private_note"],
    ['Waiting => "pending"', 'Waiting => "ready"'],
  ]) plan(a, file(t, archive.replace(from, to)), false);
});

test("split and merged recovery states can hide a validated reply projection", t => {
  const hide = path => readFileSync(resolve(import.meta.dirname, path), "utf8").replace("detail: slip", 'detail: ""');
  const a = file(t, hide("../../auto-holdout/field/pickup/app.gamma"));
  const changed = hide("pickup.gamma").replace("enter Opened(proof.slip)", 'enter Opened("other")');
  const b = file(t, changed);
  plan(a, b, false, true);
  const proof = plan(a, b, true);
  assert.deepEqual(proof.omitted, ["Opened"]);
  assert.equal(proof.common, plan(b, a, true).common);
  assert.equal(proof.pairs.filter(([left]) => left === "Tracing").length, 2);
  for (const [from, to] of [
    ["if confirms(slot, proof)", 'if proof.slip != ""'],
    ["history(slot, timeout: 3s)", "history(slot, timeout: 5s)"],
    ["stay Offered(offer)", "enter Offered(offer)"],
    ["enter AfterTimeout(slot)", 'enter AfterTimeout(slot with { lease: "lost" })'],
  ]) plan(a, file(t, changed.replace(from, to)), false);
});

test("the same rule handles a terminal start and an inline terminal record, never a live field", t => {
  const start = `module Desk
version 1
states v1 { terminal Done(String) }
machine Desk(order: String) { init(text: String) => enter Done(text) }
view v1 -> String { Done(note) => "closed" }`;
  const immediate = plan(file(t, start), file(t, start.replace("enter Done(text)", "enter Done(order)")), true);
  assert.deepEqual(immediate.pairs, []);
  assert.deepEqual(immediate.omitted, ["Done"]);
  const inline = `module Desk
version 1
event { Save }
states v1 { Ready(String) terminal Done { shown: String, note: String } }
machine Desk(order: String) {
  init(text: String) => enter Ready(text)
  state Ready(current) { on Save => enter Done { shown: order, note: current } }
}
view v1 -> String { Ready(text) => "waiting" Done(ticket) => ticket.shown }`;
  const a = file(t, inline);
  assert.deepEqual(plan(a, file(t, inline.replace("note: current", "note: order")), true).omitted, ["Done.note"]);
  plan(a, file(t, inline.replace("enter Ready(text)", "enter Ready(order)")), false);
});

test("a validator can inspect a concealed record member", async t => {
  const restrict = s => s.replace("event {", 'type Nonempty = Ticket where self.private_note != ""\nevent {')
    .replace("Returned(Ticket)", "Returned(Nonempty)");
  const a = file(t, restrict(desk)), b = file(t, restrict(archive));
  plan(a, b, false);
  for (const path of [a, b]) {
    const { bindings: { createDesk } } = await compile(gamma, path);
    const notices = [];
    const client = createDesk({ db: ":memory:", nowMs: () => 0,
      externals: { Ledger: { closed(x) { notices.push(x); } } } });
    try {
      client.create("job", {});
      const confirm = () => client.confirm("job", { reference: "417", privateNote: "" });
      if (path === a) {
        assert.throws(confirm, { name: "RefinementError" });
        assert.deepEqual(notices, []);
      } else {
        assert.equal(confirm().state.tag, "Returned");
        assert.deepEqual(notices, [{ reference: "417" }]);
      }
    } finally { await client.close(); }
  }
});

function gauge(arg, target, body) {
  return `module Gauge
version 1
type Positive = Int where self > 0
fn keep(x: Int) -> Int { 1 }
event { Save(${arg}) }
states v1 { Ready terminal Done(${target}) }
machine Gauge {
  init() => enter Ready
  state Ready { on Save(n) => { ${body} } }
}
view v1 -> String { Ready => "ready" Done(number) => "done" }`;
}

test("hidden computations can fail before the commit, even after a binding is shadowed", async t => {
  const unreachable = x => file(t, gauge("Int", "Int", "if false { enter Done(" + x + ") } else { enter Done(1) }"));
  plan(unreachable("1"), unreachable("1 / n"), false);
  for (const [arg, target, body, n, error] of [
    ["Int", "Int", "enter Done(10 / n)", 0, "ArithmeticError"],
    ["Int", "Int", "enter Done(keep(10 / n))", 0, "ArithmeticError"],
    ["Int", "Int", "enter Done(n + 1)", Number.MAX_SAFE_INTEGER, "ArithmeticError"],
    ["Int", "Nat", "enter Done(n)", -1, "ProtocolError"],
    ["Int", "Positive", "enter Done(n)", 0, "RefinementError"],
    ["Nat", "Nat", "let n = n - 1 enter Done(n)", 0, "ProtocolError"],
    ["Nat", "Nat", "match Some(n - 1) { Some(n) => enter Done(n) None => enter Done(1) }", 0, "ProtocolError"],
  ]) {
    const old = body.replace(/enter Done\(.*?\)(?= |$)/, "enter Done(1)");
    const a = file(t, gauge(arg, target, old)), b = file(t, gauge(arg, target, body));
    plan(a, b, false);
    for (const path of [a, b]) {
      const { bindings: { createGauge } } = await compile(gamma, path);
      const client = createGauge({ db: ":memory:", nowMs: () => 0, externals: {} });
      try {
        client.create("id", {});
        if (path === a) assert.equal(client.save("id", n).state.tag, "Done");
        else {
          assert.throws(() => client.save("id", n), { name: error });
          assert.equal(client.get("id").state.tag, "Ready");
        }
      } finally { await client.close(); }
    }
  }
});

test("the old relation keeps concealed data and the new one still requires explicit machine views", t => {
  for (const [kind, first, next] of [["String", '"blue"', '"red"'], ["Int", "7", "n"], ["Nat", "n", "1"], ["Bool", "true", "false"]]) {
    const source = x => gauge(kind, kind, "enter Done(" + x + ")");
    const a = file(t, source(first)), b = file(t, source(next));
    plan(a, b, false, true);
    assert.deepEqual(plan(a, b, true).omitted, ["Done"]);
    const raw = x => file(t, source(x).split("view v1")[0]);
    assert.match(plan(raw(first), raw(next), false), /view/);
  }
  const task = `module ReturnDesk
version 1
external Desk { send readonly count(timeout: Duration) -> Ready | TimedOut }
task ReturnDesk() -> String uses Desk {
  let note: String = await Desk.count(timeout: 1s) as Waiting {
    Ready => resume "blue"
    TimedOut => return "grey"
  }
  return note
}
view v1 -> String { Waiting => "waiting" Returned(note) => "done" }`;
  assert.match(plan(file(t, task), file(t, task.replace("blue", "red")), false), /tasks/);
});

// Each of two stored strings and the emitted argument can copy either
// input or a constant. Each view independently reveals one of the strings
// or hides it. The empty string can additionally make the guard reject.
async function answers(path) {
  const { bindings: { createDesk, deskViews } } = await compile(gamma, path);
  const rows = [], choices = ["", "a", "b"];
  const delivered = [];
  const client = createDesk({ db: ":memory:", nowMs: () => 0,
    externals: { Ledger: { closed(value) { delivered.push(value); } } } });
  try {
    for (const reference of choices) for (const privateNote of choices) {
      const id = String(rows.length);
      client.create(id, {});
      let accepted = true;
      try { client.confirm(id, { reference, privateNote }); }
      catch (error) {
        assert(error instanceof ContractError);
        accepted = false;
      }
      const { state } = client.get(id);
      rows.push([accepted, state.tag, deskViews.v1(state), deskViews.v2(state), delivered.splice(0)]);
    }
  } finally { await client.close(); }
  return rows;
}

test("the proof and independent SQLite answers agree across every choice of two fields, two views and one emit", async t => {
  const ref = "c.reference", note = "c.private_note", choices = [ref, note, '"a"'];
  let proved = 0, refused = 0;
  for (const first of [false, true]) for (const second of [false, true]) {
    const base = desk.replace("=> t.reference", "=> " + (first ? "t.reference" : '"closed"'))
      .replace("display: t.reference", "display: " + (second ? "t.private_note" : '"closed"'));
    const a = file(t, base), before = await answers(a);
    for (const x of choices) for (const y of choices) for (const z of choices) {
      const candidate = base.replace("reference: c.reference", "reference: " + x)
        .replace("private_note: c.private_note", "private_note: " + y)
        .replace("Ledger.closed(c.reference)", "Ledger.closed(" + z + ")");
      const b = file(t, candidate);
      const same = (!first || x === ref) && (!second || y === note) && z === ref;
      plan(a, b, same);
      if (same) {
        assert.deepEqual(await answers(b), before);
        proved++;
      } else {
        assert.notDeepEqual(await answers(b), before);
        refused++;
      }
    }
  }
  assert.deepEqual({ proved, refused }, { proved: 16, refused: 92 });
});

const wait = `module Desk
version 1
event { Tap Start }
states v1 { Waiting terminal Done }
machine Desk {
  init() => enter Waiting
  state Waiting {
    on Tap => stay Waiting
    on Start => enter Done
  }
}
view v1 -> String { Waiting => "pending" Done => "done" }`;

async function tap(path, start = false) {
  const { bindings: { deskMachine: machine, deskViews } } = await compile(gamma, path);
  const calls = [];
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
  const runner = createRunner(machine, store, {
    execEmit: assert.fail,
    async execSend({ kind }) { calls.push(kind); return { tag: "Found" }; },
  });
  try {
    runner.create("one", {});
    if (start) runner.dispatch("one", { kind: "Start" });
    const event = { kind: "Tap" };
    now = 500;
    const raw = machine.step(runner.getState("one").state, event, () => 1, now, {});
    runner.dispatch("one", event);
    const wake = runner.wake("one");
    await runner.pump("one");
    return { entered: raw.entered, wake, calls, view: deskViews.v1(runner.getState("one").state) };
  } finally { store.close(); }
}

test("entry can change a marker, restart a timer or cancel a pending request", async t => {
  const pair = s => [file(t, s), file(t, s.replace("stay Waiting", "enter Waiting"))];
  const [a, b] = pair(wait);
  const left = await tap(a), right = await tap(b);
  assert.equal(left.entered, false);
  assert.deepEqual(right, { ...left, entered: true });
  assert.equal(left.view, "pending");
  plan(a, b, false, true);
  assert.deepEqual(plan(a, b, true).entryFlags, ["Waiting on Tap · stay → enter"]);
  assert.deepEqual(plan(b, a, true).entryFlags, ["Waiting on Tap · enter → stay"]);
  plan(a, file(t, wait.replace("stay Waiting", "enter Done")), false);
  plan(...pair(wait.replace("Tap Start", "Tap Start Later").replace("on Tap", "defer Later on Tap")), false);

  const timed = pair(wait.replace("state Waiting {", "state Waiting after 2s => Late { on Late => enter Done"));
  plan(...timed, false);
  assert.equal((await tap(timed[0])).wake.dueAtMs, 2000);
  assert.equal((await tap(timed[1])).wake.dueAtMs, 2500);

  const queued = wait.replace("machine Desk {", `external Mail {
    send readonly check(timeout: Duration) -> Found | TimedOut
  }
  machine Desk uses Mail {`).replace("on Tap", "on Mail.check::{Found | TimedOut} => enter Done on Tap");
  const send = "send Mail.check(timeout: 1s)";
  for (const start of [false, true]) {
    const armed = pair(start
      ? queued.replace("Start => enter Done", "Start => { " + send + " stay Waiting }")
      : queued.replace("init() => enter Waiting", "init() => { " + send + " enter Waiting }"));
    plan(...armed, false);
    const first = await tap(armed[0], start), second = await tap(armed[1], start);
    assert.deepEqual(first.calls, ["Mail.check"]);
    assert.equal(first.view, "done");
    assert.deepEqual(second.calls, []);
    assert.equal(second.view, "pending");
  }
});
