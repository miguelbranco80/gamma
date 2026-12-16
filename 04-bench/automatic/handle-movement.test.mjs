import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { runTlc } from "../../compiler/tlc.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { evidence } from "../../compiler/bin/model/witness-store.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname, "../../tools/tla2tools.jar"));

function fixture(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-move-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, source);
  const out = join(dir, "model");
  const tla = () => invoke(dir, gamma, ["tla", file, out]);
  const verify = (...flags) => {
    const p = invoke(dir, gamma, ["verify", file, "--json", ...flags]);
    assert.match(p.stdout, /^\{/, p.stderr);
    return JSON.parse(p.stdout);
  };
  const start = async (name, args = {}) => {
    const machine = (await compile(gamma, file)).bindings[name];
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
    t.after(() => store.close());
    store.createInstance(machine, "id", args);
    return {
      step: (kind, extra) => store.dispatchEvent(machine, "id", { kind, ...extra }).state,
      claim: () => store.claimPendingOutbox("id", 0, machine.protocol.command),
    };
  };
  // Direct exports must stand alone, without relying on the graph auditor
  // rejecting a stale presence flag after TLC has passed a false invariant.
  const refuteUnsent = module => {
    const built = tla();
    assert.equal(built.status, 0, built.stderr);
    const p = runTlc(["-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC",
      "-workers", "1", "-cleanup", module], { cwd: out, encoding: "utf8", timeout: 30000 });
    assert.ifError(p.error);
    assert.match(p.stdout + p.stderr, /Invariant Inv_unsent is violated/);
  };
  return { file, tla, verify, start, refuteUnsent };
}

const move = `module Move
version 1
linear type Job { id: String }
external Log { send add(item: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
event { Shift, Submit }
states v1 {
  Fresh { left: Option<Job>, right: Option<Job> }
  Moved { left: Option<Job>, right: Option<Job> }
  Waiting { left: Option<Job>, right: Option<Job> }
}
machine Move() uses Log {
  init() => enter Fresh { left: Some(Job { id: "job" }), right: None }
  state Fresh(s) {
    ignore Submit
    on Shift => match s.left {
      None => stay Fresh(s)
      Some(job) => match s.right {
        None => enter Moved { left: None, right: Some(job) }
        Some(other) => stay Fresh { left: Some(job), right: Some(other) }
      }
    }
  }
  state Moved(s) {
    ignore Shift
    on Submit => {
      if let None = s.left { send Log.add("actual", timeout: 1s) }
      enter Waiting(s)
    }
  }
  state Waiting(s) {
    ignore Shift
    on Submit => stay Waiting(s)
    on Log.add::{Saved | TimedOut | UncertainCrash} => stay Waiting(s)
  }
}
contract { invariant unsent: always !pending(Log.add) }`;

test("a moved item vacates its old slot, enabling the same send in SQLite, raw TLC and the graph", async t => {
  const { start, refuteUnsent, verify } = fixture(t, move);
  const { step, claim } = await start("moveMachine");
  assert.deepEqual(step("Shift").value, { left: { tag: "None" }, right: { tag: "Some", value: { id: "job" } } });
  step("Submit");
  const requests = claim();
  assert.deepEqual(requests.map(r => [r.kind, r.payload.item]), [["Log.add", "actual"]]);

  refuteUnsent("Move");
  const report = verify();
  assert.equal(report.status, "counterexample");
  assert.deepEqual(report.trace.map(a => a.event), ["init", "Shift", "Submit"]);
  const automatic = verify("--automatic");
  assert.equal(automatic.status, "analyzed");
  assert.equal(automatic.automatic.requests.find(r => r.operation === "Log.add").maxSends, requests.length);
});

const inner = `module Inner
version 1
linear type Job = None | Active(String)
external Log { send add(item: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
event { Submit }
states v1 {
  Ready { left: Option<Job> }
  Waiting { left: Option<Job> }
}
machine Inner uses Log {
  init(h: Job) => enter Ready { left: Some(h) }
  state Ready(s) {
    on Submit => match s.left {
      None => stay Ready(s)
      Some(job) => {
        if let None = job { send Log.add("actual", timeout: 1s) }
        enter Waiting { left: Some(job) }
      }
    }
  }
  state Waiting(s) {
    on Submit => stay Waiting(s)
    on Log.add::{Saved | TimedOut | UncertainCrash} => stay Waiting(s)
  }
}
contract { invariant unsent: always !pending(Log.add) }`;

test("Some(None) is a present handle whose own tag is None", async t => {
  const { start, refuteUnsent, verify } = fixture(t, inner);
  for (const h of [{ tag: "None" }, { tag: "Active", value: "ok" }]) {
    const { step, claim } = await start("innerMachine", { h });
    assert.deepEqual(step("Submit").value.left, { tag: "Some", value: h });
    assert.deepEqual(claim().map(r => r.payload.item), h.tag === "None" ? ["actual"] : []);
  }
  refuteUnsent("Inner");
  assert.equal(verify().status, "counterexample");
  const automatic = verify("--automatic");
  assert.equal(automatic.status, "analyzed");
  assert.equal(automatic.automatic.requests.find(r => r.operation === "Log.add").maxSends, 1);
});

const relay = `module Relay
version 1
linear type Job { id: String }
external Log { send add(item: String, timeout: Duration) -> Saved closes Job(id: item) | TimedOut | UncertainCrash }
event { Shift, Submit }
states v1 {
  Fresh { left: Option<Job> }
  Direct(Job)
  Moved { right: Option<Job> }
  Waiting { right: Option<Job> }
  terminal Done
}
machine Relay() uses Log {
  init() => enter Fresh { left: Some(Job { id: "job" }) }
  state Fresh(s) {
    ignore Submit
    on Shift => match s.left {
      None => stay Fresh(s)
      Some(h) => { let alias = h enter Direct(alias) }
    }
  }
  state Direct(h) {
    ignore Submit
    on Shift => { let packed = Some(h) enter Moved { right: packed } }
  }
  state Moved(s) {
    ignore Shift
    on Submit => {
      if let Some(j) = s.right { send Log.add(j.id, timeout: 1s) }
      enter Waiting(s)
    }
  }
  state Waiting(s) {
    ignore Shift
    on Submit => stay Waiting(s)
    on Log.add::{TimedOut | UncertainCrash} => stay Waiting(s)
    on Log.add::Saved => match s.right {
      Some(h) => { close h enter Done }
      None => enter Done
    }
  }
}
contract {
  invariant held: always (!is_terminal ==> linear_live)
  invariant cleared: always (is_terminal ==> !linear_live)
  witness done: is_terminal
}`;

test("move to required storage, repack under a new name and close just the new owner", async t => {
  const { start, verify } = fixture(t, relay);
  const { step, claim } = await start("relayMachine");
  assert.equal(step("Shift").tag, "Direct");
  assert.equal(step("Shift").value.right.value.id, "job");
  step("Submit");
  const [{ payload, attemptId, claimGen }] = claim();
  assert.equal(payload.item, "job");
  assert.equal(step("Log.add::Saved", { attemptId, claimGen }).tag, "Done");
  const report = verify();
  assert.equal(report.status, "bounded", JSON.stringify(report.diagnostics));
  assert.equal(report.witnesses[0].status, "reached");
  assert.deepEqual(report.witnesses[0].trace.map(s => s.state), ["Fresh", "Direct", "Moved", "Waiting", "Done"]);
});

test("an opaque transfer refuses the model before emitting a stale flag", async t => {
  const opaque = move.replace("external Log", "fn hold(h: Job) -> Job { h }\nexternal Log")
    .replace("right: Some(job)", "right: Some(hold(job))");
  const { start, tla } = fixture(t, opaque);
  const { step } = await start("moveMachine");
  assert.equal(step("Shift").value.right.value.id, "job");
  const p = tla();
  assert.equal(p.status, 1);
  assert.match(p.stderr, /E0820.*handle movement/);
});

test("query the committed slot before and after moving, holding directly and closing", async t => {
  const source = relay.replace("witness done: is_terminal", `
    witness initial: holds(Fresh.left) && linear_live
    witness direct: in Direct && linear_live && !holds(Fresh.left)
    witness moved: holds(Moved.right) && !holds(Fresh.left)
    witness closed: is_terminal && !linear_live && !holds(Moved.right)`);
  const { verify, start, file } = fixture(t, source);
  const { step, claim } = await start("relayMachine");
  const states = [step("Shift"), step("Shift"), step("Submit")];
  const [{ attemptId, claimGen }] = claim();
  states.push(step("Log.add::Saved", {attemptId,claimGen}));
  assert.deepEqual(states.map(s=>s.tag), ["Direct","Moved","Waiting","Done"]);
  assert.equal(states[1].value.right.tag,"Some");
  const r = verify();
  assert.equal(r.status,"bounded",JSON.stringify(r.diagnostics));
  const samples = r.witnesses.map(w => w.execution);
  assert.deepEqual(samples.map(s=>s.status),Array(4).fill("replayed"));
  assert.deepEqual(samples.map(s=>s.observed.obligations),[
    { live:true, slots:{left:true} },
    { live:true, slots:{} },
    { live:true, slots:{right:true} },
    { live:false, slots:{} },
  ]);
  assert.deepEqual(samples[3].proof.atoms.map(a=>a.holds),[true,false,false]);

  // Independent control. Keep state tag, trace, requests and even the
  // schema valid. Removing just this handle must falsify the condition.
  const ordinary = await program(gamma,file,await program(gamma,file));
  const p = {...ordinary,linear:samples[2].linearTypes};
  const { term, observed:{ trace }, rows } = samples[2];
  const state = {tag:"Moved",value:{right:{tag:"None"}}};
  p.machine.protocol.state(p.machine.version,state);
  assert.throws(()=>evidence(p,term,{state,trace,rows,states:[{},states[0],state]}),/formula was false/);
  const malformed = {tag:"Moved",value:{right:{tag:"Some"}}};
  assert.throws(()=>evidence(p,term,{state:malformed,trace,rows,states:[]}),/Invalid state/);
});

test("Some(None) is occupied. An empty former slot stays empty", t => {
  const held = fixture(t,inner.replace("invariant unsent: always !pending(Log.add)",
    "witness some: pending(Log.add) && holds(Waiting.left) && linear_live")).verify();
  assert.equal(held.status,"bounded",JSON.stringify(held.diagnostics));
  const proof = held.witnesses[0].execution;
  assert.equal(proof.status,"replayed",JSON.stringify(proof));
  assert.deepEqual(proof.inputs[0].init.h,{tag:"None"});
  assert.deepEqual(proof.observed.obligations,{live:true,slots:{left:true}});
  const moved = fixture(t,move.replace("invariant unsent: always !pending(Log.add)",
    "witness other: in Moved && !holds(Moved.left) && holds(Moved.right)")).verify();
  assert.equal(moved.status,"bounded",JSON.stringify(moved.diagnostics));
  const sample = moved.witnesses[0].execution;
  assert.equal(sample.status,"replayed");
  assert.deepEqual(sample.observed.obligations,{live:true,slots:{left:false,right:true}});
  assert.deepEqual(sample.proof.atoms.map(a=>a.holds),[true,false,true]);
});
