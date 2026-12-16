import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

async function build(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-shadow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "trial.gamma");
  writeFileSync(file, source);
  const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
  const { bindings } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  t.after(() => store.close());
  return { store, machine: bindings.trialMachine };
}

test("send reads the previous id for its payload and timeout, then binds the new attempt", async t => {
  const { store, machine } = await build(t, `module Trial
version 1
linear type Job { id: Int }
external Jobs { send readonly drain(id: Int, timeout: Duration) -> Drained closes Job(id) | TimedOut }
event {}
states v1 { Waiting { job: Job, attempt: AttemptId } terminal Done(AttemptId) }
machine Trial(id: Int, first: Bool) uses Jobs {
  init() => {
    let h = Job { id: id }
    if first {
      let id = send Jobs.drain(id, timeout: id)
      enter Waiting { job: h, attempt: id }
    } else {
      let fresh = send Jobs.drain(id, timeout: id)
      enter Waiting { job: h, attempt: fresh }
    }
  }
  state Waiting(s) {
    ignore Jobs.drain::TimedOut
    on Jobs.drain::Drained => { close s.job enter Done(s.attempt) }
  }
}`);
  for (const first of [true, false]) {
    const instance = String(first);
    store.createInstance(machine, instance, { id: 37, first });
    const [request] = store.claimPendingOutbox(instance, 0, machine.protocol.command);
    assert.deepEqual(request.payload, { id: 37 });
    assert.equal(request.timeoutMs, 37);
    const { attemptId, claimGen } = request;
    const result = store.dispatchEvent(machine, instance, { kind: "Jobs.drain::Drained", attemptId, claimGen });
    assert.deepEqual(result.state, { tag: "Done", value: attemptId });
  }
});

test("sequential lets see the prior value in helpers, inline conditionals and decisions", async t => {
  const { store, machine } = await build(t, `module Trial
version 1
fn bump(x: Int) -> Int { let x = x + 1 let x = x + 2 x }
event { Add(Int) }
states v1 { Waiting(Int) terminal Done(Int) }
machine Trial(x: Int, first: Bool) {
  init() => {
    let x = bump(x)
    let x = if first { let x = x + 4 x } else { x }
    enter Waiting(x)
  }
  state Waiting(x) {
    on Add(delta) => { let delta = delta + x let delta = delta + 8 enter Done(delta) }
  }
}`);
  for (const first of [true, false]) {
    const key = String(first);
    const { state } = store.createInstance(machine, key, { x: 10, first });
    assert.equal(state.value, first ? 17 : 13);
    const result = store.dispatchEvent(machine, key, { kind: "Add", payload: 20 });
    assert.equal(result.state.value, first ? 45 : 41);
  }
});

test("nested patterns on one line read the enclosing match and if-let payloads", async t => {
  const { store, machine } = await build(t, `module Trial
version 1
external Trace { emit seen(value: Int) }
event { Choose(Option<Int>), Probe(Option<Int>) }
states v1 { Waiting(Option<Int>) terminal Done(Int) }
machine Trial(initial: Option<Int>) uses Trace {
  init() => enter Waiting(initial)
  state Waiting(saved) {
    on Choose(input) => match input { Some(n) => match saved { Some(m) => enter Done(n + m) None => enter Done(n) } None => enter Done(0) }
    on Probe(input) => { if let Some(n) = input { if let Some(m) = saved { emit Trace.seen(n + m) } } enter Done(0) }
  }
}`);
  for (const kind of ["Choose", "Probe"]) {
    store.createInstance(machine, kind, { initial: { tag: "Some", value: 7 } });
    const result = store.dispatchEvent(machine, kind, { kind, payload: { tag: "Some", value: 35 } });
    assert.equal(kind === "Choose" ? result.state.value : result.emits[0].payload.value, 42);
  }
});

test("record updates follow the Gamma type of the argument even when its wire key matches the state", async t => {
  const source = `module Trial
version 1
event { Tick { fee_bps: Int } }
states v1 { Ready { feeBps: Int } terminal Done(Int) }
machine Trial {
  init() => enter Ready { feeBps: 0 }
  state Ready(st) {
    on Tick(input) => {
      if input.fee_bps == 1 {
        let b = input with { fee_bps: 3 }
        enter Done(b.fee_bps)
      } else { stay Ready(st) }
    }
  }
}`;
  const { store, machine } = await build(t, source);
  store.createInstance(machine, "test", {});
  const { state } = store.dispatchEvent(machine, "test", { kind: "Tick", payload: { feeBps: 1 } });
  assert.deepEqual(state, { tag: "Done", value: 3 });
  await assert.rejects(build(t, source.replace("fee_bps: 3", "feeBps: 3")), /E0106.*feeBps/);
  await assert.rejects(build(t, source.replace("input with", "input.fee_bps with")), /E0106.*requires a record/);
});

test("a fractional clock cannot open a path excluded by the integer model", async t => {
  const { machine } = await build(t, `module Trial
version 1
external Repo { send readonly lookup(value: Int, timeout: Duration) -> Hit | TimedOut }
event { Tick }
states v1 { Open Waiting terminal Done }
machine Trial uses Repo {
  init() => enter Open
  state Open {
    on Tick => {
      if now > 0 && now < 1 {
        send Repo.lookup(1, timeout: 1s)
        enter Waiting
      } else { stay Open }
    }
  }
  state Waiting {
    ignore Tick
    on Repo.lookup::{Hit | TimedOut} => enter Done
  }
}`);
  let now = 0;
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => now });
  t.after(() => db.close());
  const before = db.createInstance(machine, "one", {});
  const tick = { kind: "Tick", eventId: "first" };
  const failure = { name: "ProtocolError", path: "now" };
  for (now of [0.5, NaN, -Infinity, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1]) {
    assert.throws(() => machine.init({}, assert.fail, now, {}), failure);
    assert.throws(() => machine.step(before.state, tick, assert.fail, now, {}), failure);
    assert.throws(() => db.createInstance(machine, "next", {}), failure);
    assert.throws(() => db.dispatchEvent(machine, "one", tick), failure);
    assert.throws(() => db.deriveWake("one"), failure);
    assert.equal(db.getState("one").version, before.version);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox").get().n, 0);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM consumed_events").get().n, 0);
  }
  now = Number.MIN_SAFE_INTEGER;
  db.createInstance(machine, "next", {});
  now = Number.MAX_SAFE_INTEGER;
  const admitted = db.dispatchEvent(machine, "one", tick);
  assert.equal(admitted.accepted, true);
  assert.equal(admitted.state.tag, "Open");
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox").get().n, 0);
});
