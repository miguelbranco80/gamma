// Exercise the actual public compiler, generated decisions, durable timer
// rows and the concrete labelled transitions accepted by TLC.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const fresh = `module Fired
version 1
event { Next }
states v1 { Hold Open { n: Nat } terminal Done terminal Skipped }
machine Fired {
  init() => enter Hold
  state Hold after 10ms => Alarm {
    defer Alarm
    on Next => enter Open { n: 0 }
  }
  state Open(s) after 20ms => Alarm {
    on Alarm => if s.n == 0 { stay Open { n: 1 } } else { enter Done }
    on Next => enter Skipped
  }
}
contract {
  invariant withheld: always (in Hold ==> !seen(Alarm))
  witness both: in Done
}`;

const mixed = `module Fired
version 1
event { Next Save }
states v1 { Hold Transit Open terminal Done }
machine Fired {
  init() => enter Hold
  state Hold after 10ms => Alarm {
    defer Alarm, Save
    on Next => enter Transit
  }
  state Transit after 20ms => Bell {
    defer Alarm, Bell, Save
    on Next => enter Open
  }
  state Open {
    on Alarm => stay Open
    on Save => stay Open
    on Bell => enter Done
    on Next => enter Done
  }
}
contract {
  invariant withheld: always ((in Hold || in Transit) ==> !(seen(Alarm) || seen(Bell) || seen(Save)))
}`;

async function compile(t, source) {
  const p = project(t);
  const { report, out } = p.verify(source, null, "bounded");
  assert.deepEqual(report.bounds, { instances: 1, maxDeferred: 4, maxDeferredCallers: 2, maxDeferredTimers: 2 });
  assert.ok(report.projection.timerDeclarations.some(timer => timer.deferred));
  const { firedMachine: machine } = await p.build();
  return { machine, report, dir: p.dir, graph: readFileSync(join(out, "Control.dot"), "utf8") };
}

function open(t, machine, dbPath = ":memory:") {
  let now = 100;
  const trace = [];
  const store = new SqliteGammaStore({ dbPath, bootId: "a", nowMs: () => now, onTrace: e => trace.push(e) });
  t.after(() => store.close());
  const runner = createRunner(machine, store, { execSend: assert.fail, execEmit: assert.fail });
  runner.create("a", {});
  const items = () => store.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id='a' ORDER BY seq")
    .all().map(r => JSON.parse(r.event_json));
  return {
    store, runner, trace, items,
    fire: async ms => { now += ms; assert.equal((await runner.pump("a")).timersFired, 1); },
    send: kind => runner.dispatch("a", { kind }),
    active: () => store.findDueTimers("a", Number.MAX_SAFE_INTEGER),
  };
}

// Follow the actual trace, preserving same-name deliveries on different
// channels. At the end compare the whole queue and the live timer bit.
function confirm(graph, app) {
  let id = graph.match(/^(-?\d+) \[label=.*?,style = filled\]/m)[1];
  const snapshot = () => graph.split("\n").find(l => l.startsWith(id + " [label=")).replaceAll('\\"', '"');
  const edges = [...graph.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)];
  let from = app.trace[0].stateTag;
  for (const step of app.trace.slice(1)) {
    const modes = step.deferred ? ["Defer"] : step.phase === "Replay" ? ["Replay", "ReplayIgnore"] : ["Step", "IgnoreTimer"];
    const labels = modes.map(mode => [mode, from, step.eventKind].join("_"));
    const matching = edges.filter(([,src,,label]) => src === id && labels.includes(label.replace(/_\d+$/, "")));
    assert.equal(matching.length, 1, "unique TLC edge for " + labels);
    id = matching[0][2];
    from = step.stateTag;
    assert.ok(snapshot().includes('state = "' + from + '"'), snapshot());
  }
  const last = snapshot();
  const queue = [...last.match(/deferred = <<(.*?)>>/)[1].matchAll(/"(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(queue, app.items().map(e => e.kind));
  assert.equal(/timerTurn = [12]/.test(last), app.active().length > 0);
}

test("replaying an old firing preserves the destination's fresh same-name timer", async t => {
  const { machine, graph, report } = await compile(t, fresh);
  const app = open(t, machine);
  const [original] = app.active();
  app.store.upgrade(machine);
  await app.fire(10);
  assert.deepEqual(app.items(), [{ kind: "Alarm", timerId: original.timerId, payload: { at: 110 } }]);
  assert.equal(app.active().length, 0);
  app.store.upgrade(machine);
  app.send("Next");
  assert.deepEqual(app.runner.getState("a").state, { tag: "Open", value: { n: 1 } });
  const [next] = app.active();
  assert.notEqual(next.timerId, original.timerId);
  assert.equal(next.dueAtMs, 130);
  assert.ok(app.runner.dispatch("a", { kind: "Alarm", timerId: original.timerId }).duplicate);
  assert.throws(() => app.send("Alarm"), /Invalid input channel/);
  confirm(graph, app);
  await app.fire(20);
  assert.equal(app.runner.getState("a").state.tag, "Done");
  assert.deepEqual(report.witnesses[0].trace.map(s => s.event),
    app.trace.map(e => e.phase === "Init" ? "init" : e.eventKind));
  assert.deepEqual(app.trace.map(e => e.phase), ["Init", "Step", "Step", "Replay", "Step"]);
  confirm(graph, app);
});

test("two callers and two fired timers share one ordered FIFO, including the suffix at termination", async t => {
  const { machine, graph } = await compile(t, mixed);
  for (const earlier of [true, false]) {
    const app = open(t, machine);
    if (earlier) app.send("Save");
    await app.fire(10);
    app.send("Save");
    app.send("Next");
    await app.fire(20);
    if (!earlier) app.send("Save");
    const fifo = earlier ? ["Save", "Alarm", "Save", "Bell"] : ["Alarm", "Save", "Bell", "Save"];
    assert.deepEqual(app.items().map(e => e.kind), fifo);
    confirm(graph, app);
    app.send("Next");
    assert.deepEqual(app.trace.filter(e => e.phase === "Replay").map(e => e.eventKind), fifo.slice(0, earlier ? 4 : 3));
    assert.deepEqual(app.items().map(e => e.kind), earlier ? [] : ["Save"]);
    app.store.upgrade(machine);
    confirm(graph, app);
  }
});

test("an earlier timer can remain deferred across a state that replays a later caller", async t => {
  const source = mixed.replace("defer Alarm, Bell, Save", "defer Alarm, Bell\n    on Save => stay Transit")
    .replace("(in Hold || in Transit)", "in Hold");
  const { machine, graph } = await compile(t, source);
  const app = open(t, machine);
  await app.fire(10);
  const original = app.items();
  app.send("Save");
  app.send("Next");
  assert.deepEqual(app.items(), original);
  assert.equal(app.trace.at(-1).eventKind, "Save");
  confirm(graph, app);
  app.send("Next");
  assert.equal(app.trace.at(-1).eventKind, "Alarm");
  confirm(graph, app);
});

test("implicit scoped ignore and explicit ignore consume replay without recording a handler", async t => {
  for (const own of [true, false]) {
    const source = fresh.replace("witness both: in Done", "invariant unseen: always (!seen(Alarm))")
      .replace("after 20ms => Alarm", own ? "after 20ms => Alarm" : "")
      .replace(/    on Alarm => if.*/, own ? "    ignore Alarm" : "");
    const { machine, graph } = await compile(t, source);
    const app = open(t, machine);
    await app.fire(10);
    app.send("Next");
    assert.deepEqual(app.items(), []);
    assert.equal(app.active().length, Number(own));
    assert.equal(app.trace.at(-1).phase, "Replay");
    confirm(graph, app);
    app.store.upgrade(machine);
    if (own) await app.fire(20);
    confirm(graph, app);
  }
});

test("completion during replay retains the rest of the fired records and never runs them", async t => {
  const { machine, graph } = await compile(t, mixed.replace("on Save => stay Open", "on Save => enter Done"));
  const app = open(t, machine);
  app.send("Save");
  await app.fire(10);
  app.send("Next");
  await app.fire(20);
  const remaining = app.items().slice(1);
  app.send("Next");
  assert.deepEqual(app.items(), remaining);
  assert.deepEqual(remaining.map(e => e.kind), ["Alarm", "Bell"]);
  app.store.upgrade(machine);
  assert.equal(app.runner.wake("a").kind, "Blocked");
  confirm(graph, app);
});

test("restart preserves both an armed deadline and a retired queued generation across v1 to v2", async t => {
  const v1 = await compile(t, fresh);
  const next = fresh.replace("version 1", "version 2").replace("machine Fired {", `states v2 { Held Open { n: Nat } terminal Done terminal Skipped }
migrate v1 -> v2 {
  Hold => Held
  Open(s) => Open(s)
  Done => Done
  Skipped => Skipped
}
machine Fired {`).replace("enter Hold", "enter Held").replace("state Hold after 10ms", "state Held after 1s")
    .replace("in Hold", "in Held");
  const v2 = await compile(t, next);
  const dbPath = join(v1.dir, "restart.sqlite");
  const store = new SqliteGammaStore({ dbPath, bootId: "first", nowMs: () => 100 });
  for (const id of ["armed", "queued", "lazy"]) store.createInstance(v1.machine, id, {});
  store.upgrade(v1.machine);
  store.close();
  const due = new SqliteGammaStore({ dbPath, bootId: "second", nowMs: () => 110 });
  for (const id of ["queued", "lazy"]) {
    const [row] = due.findDueTimers(id, 110);
    assert.ok(due.dispatchEvent(v1.machine, id, { kind: row.name, timerId: row.timerId }).deferred);
  }
  due.upgrade(v1.machine);
  const queued = due.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id='queued'").get();
  const [original] = due.findDueTimers("armed", 110);
  due.close();
  const reopened = new SqliteGammaStore({ dbPath, bootId: "third", nowMs: () => 110 });
  t.after(() => reopened.close());
  const dispatch = id => reopened.dispatchEvent(v2.machine, id, { kind: "Next" });
  assert.equal(dispatch("lazy").state.value.n, 1);
  const missing = { ...v2.machine, source: { ...v2.machine.source, states: {
    ...v2.machine.source.states, Held: { ...v2.machine.source.states.Held, defer: [] },
  } } };
  assert.throws(() => reopened.upgrade(missing), /strand Alarm/);
  // A fresh v2 timer can wake this direct handler. Migration does
  // not itself replay the already queued firing in the old database.
  const direct = project(t);
  const immediate = next.replace("defer Alarm", "on Alarm => enter Done")
    .replace("witness both: in Done", "liveness fresh: always (in Held ~> !in Held)");
  direct.verify(immediate, null, "bounded");
  const { firedMachine: replacement } = await direct.build();
  assert.throws(() => reopened.upgrade(replacement), /strand Alarm/);
  assert.equal(reopened.getState("armed").schemaVer, 1);
  assert.equal(reopened.getState("queued").schemaVer, 1);
  reopened.upgrade(v2.machine);
  assert.deepEqual(reopened.findDueTimers("armed", 110), [original]);
  assert.deepEqual(reopened.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id='queued'").get(), queued);
  assert.equal(dispatch("queued").state.value.n, 1);
  assert.equal(dispatch("armed").state.value.n, 0);
  assert.equal(reopened.db.prepare("SELECT COUNT(*) n FROM deferred_inbox").get().n, 0);
});

test("wrong timer identity, duplicate, stale or ambiguous records block both upgrade and replay", async t => {
  const { machine } = await compile(t, fresh);
  const app = open(t, machine);
  app.runner.create("b", {});
  const [other] = app.store.findDueTimers("b", 110);
  await app.fire(10);
  assert.ok(app.runner.dispatch("b", { kind: "Alarm", timerId: other.timerId }).deferred);
  const [good] = app.items();
  const update = app.store.db.prepare("UPDATE deferred_inbox SET event_json=? WHERE instance_id='a'");
  const blocked = () => {
    assert.throws(() => app.store.upgrade(machine), /strand Alarm/);
    assert.throws(() => app.send("Next"), /Invalid deferred input Alarm/);
    assert.equal(app.runner.getState("a").state.tag, "Hold");
    assert.equal(app.active().length, 0);
  };
  for (const event of [
    { kind: "Alarm", payload: good.payload }, // Legacy rows lack generation data.
    { ...good, timerId: other.timerId },
    { ...good, payload: { at: 109 } },
    { ...good, attemptId: 7, claimGen: 1 },
  ]) {
    update.run(JSON.stringify(event));
    blocked();
  }
  update.run(JSON.stringify(good));
  app.store.db.prepare("UPDATE timers SET status='Cancelled' WHERE timer_id=?").run(good.timerId);
  blocked();
  app.store.db.prepare("UPDATE timers SET status='Fired' WHERE timer_id=?").run(good.timerId);
  app.store.db.prepare("INSERT INTO deferred_inbox(instance_id, event_json) VALUES ('a', ?)").run(JSON.stringify(good));
  blocked();
  assert.deepEqual(app.items(), [good, good]);
});

test("two buffered firings with one name both precede the live third generation", async t => {
  const source = fresh.replace("Hold Open", "Hold Transit Open")
    .replace("on Next => enter Open", `on Next => enter Transit
  }
  state Transit after 15ms => Alarm {
    defer Alarm
    on Next => enter Open`)
    .replace("s.n == 0", "s.n < 2").replace("stay Open { n: 1 }", "stay Open { n: s.n + 1 }");
  const { machine, graph, report } = await compile(t, source);
  const app = open(t, machine);
  await app.fire(10);
  app.send("Next");
  await app.fire(15);
  const [a,b] = app.items();
  assert.notEqual(a.timerId, b.timerId);
  assert.deepEqual(app.items().map(e => e.kind), ["Alarm", "Alarm"]);
  confirm(graph, app);
  app.send("Next");
  assert.equal(app.runner.getState("a").state.value.n, 2);
  assert.deepEqual(app.items(), []);
  assert.ok(app.active().every(e => e.timerId !== a.timerId && e.timerId !== b.timerId));
  confirm(graph, app);
  await app.fire(20);
  assert.equal(app.runner.getState("a").state.tag, "Done");
  assert.deepEqual(report.witnesses[0].trace.slice(1).map(s => s.event), app.trace.slice(1).map(e => e.eventKind));
  confirm(graph, app);
});

test("a new liveness claim cannot supply a clock that an older release consumed", async t => {
  const p = project(t);
  const before = `module Fired
version 1
event { Next }
states v1 { Hold terminal Done }
machine Fired {
  init() => enter Hold
  state Hold after 10ms => Alarm {
    ignore Alarm
    on Next => enter Done
  }
}
contract { witness leave: in Done }`;
  const next = project(t);
  const after = before.replace("version 1", "version 2")
    .replace("machine Fired", `states v2 { Held terminal Done }
migrate v1 -> v2 { Hold => Held Done => Done }
machine Fired`)
    .replace("enter Hold", "enter Held").replace("state Hold", "state Held")
    .replace("ignore Alarm", "on Alarm => enter Done")
    .replace("witness leave: in Done", "liveness leave: always (in Held ~> !in Held)");
  next.verify(after, null, "bounded");
  const { firedMachine: candidate } = await next.build();
  for (const body of ["ignore Alarm", "on Alarm => stay Hold"]) {
    p.verify(before.replace("ignore Alarm", body), null, "bounded");
    const { firedMachine: old } = await p.build();
    const app = open(t, old);
    const { store } = app;
    store.createInstance(old, "armed", {});
    await app.fire(10);
    assert.equal(app.runner.wake("a").kind, "Blocked");
    store.upgrade(old);
    assert.throws(() => store.upgrade(candidate), /strand Alarm/);
    assert.throws(() => store.dispatchEvent(candidate, "a", { kind: "Next" }), /strand Alarm/);
    assert.equal(store.getState("a").schemaVer, 1);
    assert.equal(store.getState("armed").schemaVer, 1);
    // The same release can still accept a specific instance that has a timer.
    assert.equal(store.dispatchEvent(candidate, "armed", { kind: "Next" }).state.tag, "Done");
    const cmd = spawnSync(join(import.meta.dirname, "../compiler/bin/gamma"),
      ["compat", join(p.dir, "app.gamma"), join(next.dir, "app.gamma"), "--json"], { encoding: "utf8" });
    assert.equal(cmd.status, 1, cmd.stdout + cmd.stderr);
    assert.match(cmd.stdout, /E0414/);
  }
});
