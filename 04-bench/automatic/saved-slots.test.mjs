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

const assay = `module Assay version 1
type Attempt = First | Last
external Lab { send readonly test(timeout: Duration) -> Ready | TimedOut }
states v1 { Sampling(Attempt) terminal Hold terminal Done }
machine Assay uses Lab {
  init() => { send Lab.test(timeout: 3s) enter Sampling(First) }
  state Sampling(attempt) {
    on Lab.test::Ready => enter Done
    on Lab.test::TimedOut => match attempt {
      First => { send Lab.test(timeout: 3s) enter Sampling(Last) }
      Last => enter Hold
    }
  }
}`;

test("two timeouts end the assay with the same bound for a saved constructor or Boolean", async t => {
  const flag = assay.replace("Sampling(Attempt)", "Sampling(Bool)")
    .replace("Sampling(First)", "Sampling(false)").replace("Sampling(Last)", "Sampling(true)")
    .replace("match attempt {\n      First =>", "if !attempt").replace("Last => enter Hold", "else { enter Hold");
  const base = setup(t, assay);
  for (const { input, probe } of [base, setup(t, flag)]) {
    const { automatic, inputCoverage } = input.report;
    assert.deepEqual(inputCoverage.openGuards, []);
    assert.equal(automatic.requests[0].maxSends, 2);
    assert.equal(automatic.fairActiveLoop, null);
    const g = graph(input);
    let at = g.starts[0].at;
    for (const [tag, sends] of [["Sampling", ["Lab.test"]], ["Hold", []]]) {
      const choices = g.edges.filter(e => e.src === at && e.event === "Lab.test::TimedOut");
      assert.equal(choices.length, 1);
      assert.deepEqual(choices[0].sends, sends);
      at = choices[0].dst;
      assert.equal(g.vertices[at].tag, tag);
    }
    const sample = await probe();
    assert.equal(sample.status, "sampled", sample.error);
  }

  // Reset only the stored value. The immediate state name and command
  // still match, but an additional request is now possible.
  const forged = structuredClone(base.input);
  forged.dot = forged.dot.replaceAll('slot_payload = \\"Last\\"', 'slot_payload = \\".unknown\\"');
  assert.throws(() => graph(forged), /saved payload at/);
  const reset = assay.replace("Sampling(Last)", "Sampling(First)");
  const changed = await base.probe(reset);
  assert.equal(changed.status, "disagreement", changed.error);
  const d = changed.disagreement;
  assert.deepEqual([d.replayed, d.field, d.actual, d.possible, d.trace.length],
    [true, "saved", "First", ["Last"], 2]);
  const loop = setup(t, reset).input.report.automatic;
  assert.equal(loop.requests[0].maxSends, null);
  assert.deepEqual(loop.fairActiveLoop.tags, ["Sampling"]);
});

test("only a persisted change to the attempt buys a third lab request", async t => {
  const { file } = setup(t, assay);
  const { bindings: { assayMachine: m } } = await compile(gamma, file);
  for (const corrupt of [false, true]) {
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "assay", nowMs: () => 0 });
    const claim = () => db.claimPendingOutbox("x", 0, m.protocol.command);
    const timeout = () => {
      const requests = claim();
      assert.equal(requests.length, 1);
      const { kind, attemptId, claimGen } = requests[0];
      assert.equal(kind, "Lab.test");
      db.dispatchEvent(m, "x", { kind: kind + "::TimedOut", attemptId, claimGen });
    };
    try {
      db.createInstance(m, "x", {});
      assert.equal(db.getState("x").state.value.tag, "First");
      timeout();
      assert.equal(db.getState("x").state.value.tag, "Last");
      if (corrupt) db.db.exec("UPDATE envelopes SET state_json=json_set(state_json, '$.value.tag', 'First')");
      timeout();
      assert.equal(db.getState("x").state.tag, corrupt ? "Sampling" : "Hold");
      assert.equal(claim().length, Number(corrupt));
    } finally { db.close(); }
  }
});

test("a shadowing caller replaces the entire saved constructor and keeps both choices open", async t => {
  const { input, probe } = setup(t, `module Replace version 1
type Attempt = First | Last
event { Change(Attempt) Step }
states v1 { Open(Attempt) terminal Done }
machine Replace {
  init() => enter Open(First)
  state Open(attempt) {
    on Change(attempt) => stay Open(attempt)
    on Step => match attempt { First => stay Open(Last) Last => enter Done }
  }
}`);
  const g = graph(input);
  assert.equal(input.report.inputCoverage.openGuards.length, 1);
  for (const [src, v] of g.vertices.entries()) if (v.tag === "Open") {
    const steps = g.edges.filter(e => e.src === src && e.event === "Step");
    assert.equal(steps.length, v.slots.slot_payload === ".unknown" ? 2 : 1);
  }
  assert.ok(g.vertices.some(v => v.slots.slot_payload === ".unknown"));
  const r = await probe();
  assert.equal(r.status, "sampled", r.error);
  assert.ok(r.explored.savedSlots.constructors < r.explored.decisions);
  const changed = structuredClone(input);
  changed.tla = changed.tla.replace(" as payload", "");
  assert.throws(() => graph(changed), /saved payload domain/);
});

test("an inline field, copied payload and terminal view use distinct columns even for NONE", async t => {
  const { input, probe } = setup(t, `module Shapes version 1
type Attempt = First | Last | NONE
type Round = Attempt
event { Go }
states v1 {
  Start { payload: Attempt, viewResult: Attempt }
  Carry(Round)
  Waiting(Attempt)
  terminal Complete(Attempt)
}
machine Shapes {
  init() => enter Start { payload: NONE, viewResult: First }
  state Start(s) { on Go => enter Carry(s.payload) }
  state Carry(s) { on Go => { let alias = s enter Waiting(alias) } }
  state Waiting(s) {
    on Go => match s {
      NONE => enter Complete(Last)
      First => enter Complete(First)
      Last => enter Complete(NONE)
    }
  }
}
view v1 -> String {
  Start | Carry | Waiting => "pending"
  Complete(c) => match c { NONE => "none" First => "first" Last => "last" }
}`);
  const g = graph(input);
  assert.deepEqual(input.report.inputCoverage.openGuards, []);
  assert.equal(g.vertices.length, 4);
  const vertex = tag => g.vertices.find(v => v.tag === tag);
  assert.deepEqual(vertex("Start").slots, { slot_payload: "NONE", slot_viewResult: "First" });
  for (const tag of ["Carry", "Waiting"]) assert.deepEqual(vertex(tag).slots, { slot_payload_: "NONE" });
  assert.equal(vertex("Complete").variant, "Last");
  const r = await probe();
  assert.equal(r.status, "sampled", r.error);
  assert.equal(r.explored.savedSlots.constructors, 4);
});
