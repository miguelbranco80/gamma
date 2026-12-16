// Match optional handle presence and enum constructors even when neither
// affects a public view or the set of queued operations.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-slots-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), out = join(dir, "archive");
  writeFileSync(file, source);
  const r = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const input = readArchive(out);
  return { file, input, probe: async (code = source) => {
    writeFileSync(file, code);
    return crosscheck(gamma, file, out);
  } };
}

const work = `module Shift version 1
type Destination = Retry | Stop(String)
linear type Job { id: String }
event { Start Move }
states v1 {
  Idle { first_slot: Option<String>, next_step: String }
  Busy { first_slot: Option<Job>, last_slot: Option<Job> }
  Moved { first_slot: Option<Job>, last_slot: Option<Job>, next_step: Destination }
}
machine Shift {
  init() => enter Idle { first_slot: Some("note"), next_step: "anything" }
  state Idle {
    ignore Move
    on Start => enter Busy { first_slot: Some(Job { id: "one" }), last_slot: None }
  }
  state Busy(s) {
    ignore Start
    on Move => match s.first_slot {
      None => stay Busy(s)
      Some(job) => match s.last_slot {
        None => enter Moved { first_slot: None, last_slot: Some(job), next_step: Retry }
        Some(other) => stay Busy { first_slot: Some(job), last_slot: Some(other) }
      }
    }
  }
  state Moved(s) {
    ignore Start
    on Move => stay Moved(s)
  }
}
view v1 -> String { Idle => "waiting" Busy | Moved => "working" }`;

test("moving a job or changing its next destination changes no tag, command or public value", async t => {
  const { file, probe } = setup(t, work);
  const first = await probe();
  assert.equal(first.status, "sampled", first.error);
  assert.ok(first.explored.savedSlots.presence > 0 && first.explored.savedSlots.constructors > 0);
  for (const [original, edit, key, field, actual, modeled] of [
    ["None, last_slot: Some(job)", "Some(job), last_slot: None", "firstSlot", "first_slot", "Some", "None"],
    ["next_step: Retry", 'next_step: Stop("cold")', "nextStep", "next_step", "Stop", "Retry"],
  ]) {
    const changed = await probe(work.replace(original, edit));
    assert.equal(changed.status, "disagreement", changed.error);
    const d = changed.disagreement;
    assert.equal(d.check, "slot");
    assert.ok(d.replayed);
    assert.deepEqual([d.field, d.actual, d.possible], ["saved." + field, actual, [modeled]]);
    assert.deepEqual(d.trace.slice(1).map(s => s.event.kind), ["Start", "Move"]);
    const { bindings: { shiftMachine: m, shiftViews } } = await compile(gamma, file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "slot", nowMs: () => 0 });
    try {
      db.createInstance(m, "x", {});
      for (const kind of ["Start", "Move"]) db.dispatchEvent(m, "x", { kind });
      const { state } = db.getState("x");
      assert.equal(state.tag, "Moved");
      assert.equal(shiftViews.v1(state), "working");
      assert.equal(state.value[key].tag, actual);
    } finally { db.close(); }
  }
  // Same presence, different resource identity.
  const changedId = await probe(work.replace('id: "one"', 'id: "two"'));
  assert.equal(changedId.status, "sampled", changedId.error);
});

test("only the outer Option controls presence when the job itself is named None", async t => {
  const source = `module Hold version 1
linear type Job = None | Active(String)
event { Check }
states v1 { Pending { current: Option<Job> } }
machine Hold {
  init(job: Job) => enter Pending { current: Some(job) }
  state Pending(s) { on Check => stay Pending(s) }
}`;
  const { file, probe } = setup(t, source);
  const r = await probe();
  assert.equal(r.status, "sampled", r.error);
  assert.ok(r.explored.starts >= 2);
  assert.equal(r.explored.savedSlots.presence, r.explored.decisions);
  const { bindings: { holdMachine } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "hold", nowMs: () => 0 });
  try {
    db.createInstance(holdMachine, "x", { job: { tag: "None" } });
    assert.deepEqual(db.getState("x").state.value.current, { tag: "Some", value: { tag: "None" } });
  } finally { db.close(); }
});

test("a changed drain answer is caught on entry before the cancellation reply arrives", async t => {
  const source = stripped("04-bench/exp2-payout/tests/fixtures/drain.gamma");
  const { probe } = setup(t, source);
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  const changed = await probe(source.replace("ToRejected(why)", "ToCancelled"));
  assert.equal(changed.status, "disagreement", changed.error);
  const d = changed.disagreement;
  assert.deepEqual([d.state, d.event, d.field, d.actual, d.possible],
    ["Draining", "Failed", "saved.target", "ToCancelled", ["ToRejected"]]);
  assert.equal(d.trace.length, 2);
});

test("active state and constructor declarations must agree with the TLC snapshots", t => {
  const { input } = setup(t, work);
  const reject = (edit, reason) => {
    const copy = structuredClone(input);
    edit(copy);
    assert.throws(() => graph(copy), reason);
  };
  reject(a => a.tla = a.tla.replace(/^\\\* Saved slot lin_first_slot.+$/m, ""), /saved slot variables/);
  reject(a => a.tla = a.tla.replace(/(Saved slot lin_first_slot in )\{.+\}/, '$1{"Busy2"}'), /saved slot states/);
  reject(a => a.tla = a.tla.replace(/(Saved slot lin_first_slot in )\{.+\}/, '$1{"Moved"}'), /active slot outside/);
  reject(a => a.dot = a.dot.replaceAll("lin_first_slot = TRUE", "lin_first_slot = 2"), /invalid saved presence/);
  reject(a => a.dot = a.dot.replaceAll('slot_next_step = \\"Retry\\"', 'slot_next_step = \\"Other\\"'),
    /unknown saved constructor/);
});
