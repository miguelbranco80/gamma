import assert from "node:assert/strict";
import { alteredPlan } from "./plan-mutation.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { induct, inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inspectFact } from "../../compiler/bin/model/invariant-samples.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const solve = input => execFileSync("z3", ["-in", "-smt2"], { input, encoding: "utf8" }).trim().split(/\s+/);

async function check(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-input-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, source);
  const report = sourceFacts(gamma, file, dir);
  assert.equal(report.status, "proved", report.error);
  const script = readFileSync(join(dir, report.proof.file), "utf8");
  assert.equal(hash(script), report.proof.digest);
  assert.deepEqual(solve(script), ["sat", "unsat"]);
  const { bindings, digest } = await compile(gamma, file);
  assert.equal(digest, report.digest);
  const plan = inductionPlan(gamma, file, digest);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "inputs", nowMs: () => 0 });
  t.after(() => db.close());
  const state = tag => report.states.find(s => s.tag === tag);
  return { bindings, db, plan, state, file };
}

const gauge = `module Gauge
version 1
type Minimum = Nat where self >= 12
type Reading = Minimum where self <= 20
type Sample { units: Reading, revision: Nat }
type Checked = Sample where self.revision > 0
type Envelope { sample: Checked }
event { Set(Envelope) Start Finish }
states v1 { Hold Live(Nat) terminal Low terminal Ready }
machine Gauge {
  init() => enter Hold
  state Hold {
    defer Set
    on Start => enter Live(12)
    ignore Finish
  }
  state Live(n) {
    on Set(e) => stay Live(e.sample.units)
    on Finish => if n < 12 { enter Low } else { enter Ready }
    ignore Start
  }
}`;
const set = (units, revision = 1) => ({ kind: "Set", payload: { sample: { units, revision } } });

test("checked numeric leaves survive a deferred write into a plain Nat", async t => {
  for (const [source, lower, upper, offset] of [
    [gauge, 12, 20, 0],
    [gauge.replace("self <= 20", "self < 1201"), 12, 1200, 0],
    [gauge.replace("units: Reading", "units: Nat"), 0, Number.MAX_SAFE_INTEGER, 0],
    [gauge.replace("Live(e.sample.units)", "Live(e.sample.units - 1)"), 12, 20, -1],
  ]) {
    const { bindings: { gaugeMachine: m }, db, plan, state } = await check(t, source);
    const h = plan.handlers.find(h => h.event === "Set");
    const units = h.vars["input.sample.units"];
    const prefix = plan.smt + "\n(assert " + h.domain + ")\n(assert " + (h.inputNumbers ?? "true") + ")\n";
    const admits = n => solve(prefix + "(assert (= " + units + " " + n + "))\n(check-sat)\n")[0];
    const { facts } = state("Live");
    assert.equal(state("Low").excluded, lower + offset >= 12);
    if (lower > 0) {
      assert.ok(facts.some(f => f.a === "saved" && f.op === ">=" && f.b === lower + offset));
      assert.ok(facts.some(f => f.a === "saved" && f.op === "<=" && f.b === upper + offset));
    }
    for (const n of [0, 11, 12, 13, 19, 20, 21, 1199, 1200, 1201]) {
      const accepted = lower <= n && n <= upper;
      assert.equal(admits(n), accepted ? "sat" : "unsat");
      for (const defer of [true, false]) {
        const id = n + "-" + defer;
        db.createInstance(m, id, {});
        const send = event => db.dispatchEvent(m, id, event);
        if (!defer) send({ kind: "Start" });
        if (!accepted) {
          assert.throws(() => send(set(n)), RefinementError);
          continue;
        }
        assert.equal(send(set(n)).deferred, defer);
        if (defer) send({ kind: "Start" });
        const saved = db.getState(id).state.value;
        assert.equal(saved, n + offset);
        for (const fact of facts) assert.equal(inspectFact({ saved }, fact), undefined);
        assert.equal(send({ kind: "Finish" }).state.tag, saved < 12 ? "Low" : "Ready");
      }
    }
    // A parent's predicate can reject an otherwise legal number.
    assert.throws(() => m.protocol.event(set(12, 0)), RefinementError);
    const invalid = "(assert (= " + h.vars["input.sample.revision"] + " 0))\n";
    assert.deepEqual(solve(prefix + invalid + "(check-sat)\n(assert " + h.valid + ")\n(check-sat)"), ["sat", "unsat"]);
  }
});

test("removing the protocol check in the host contradicts the saved bound", async t => {
  const { bindings: { gaugeMachine: m }, db, state } = await check(t, gauge);
  const unchecked = { ...m, protocol: { ...m.protocol, event() {} } };
  db.createInstance(unchecked, "one", {});
  db.dispatchEvent(unchecked, "one", { kind: "Start" });
  const saved = db.dispatchEvent(unchecked, "one", set(11)).state.value;
  assert.equal(saved, 11);
  assert.ok(state("Live").facts.some(f => inspectFact({ saved }, f)));
  assert.equal(db.dispatchEvent(unchecked, "one", { kind: "Finish" }).state.tag, "Low");
  assert.equal(state("Low").excluded, true);
});

test("an impossible numeric arm leaves both absent and error payloads open", async t => {
  const { bindings: { probeMachine: m }, db, plan, state } = await check(t, `module Probe
version 1
type Impossible = Nat where self > 1 && self < 1
type Positive = Nat where self > 0
event { Try(Option<Result<Impossible, Nat>>) }
states v1 { Open(Positive) terminal Empty terminal Failure terminal Success(Nat) }
machine Probe(seed: Positive) {
  init() => enter Open(seed)
  state Open(saved) {
    on Try(x) => match x {
      None => enter Empty
      Some(v) => match v {
        Err(code) => enter Failure
        Ok(n) => enter Success(n)
      }
    }
  }
}`);
  const h = plan.handlers.find(h => h.event === "Try");
  const vars = h.vars;
  // Numeric payload checks must never import context or saved refinements.
  const zero = "(and (= " + vars.saved + " 0) (= " + vars["start.seed"] + " 0))";
  const prefix = plan.smt + "\n(assert " + h.domain + ")\n(assert " + h.inputNumbers + ")\n";
  assert.deepEqual(solve(prefix + "(assert " + zero + ")\n(check-sat)\n(assert " + h.valid + ")\n(check-sat)"), ["sat", "unsat"]);
  const some = value => ({ tag: "Some", value });
  for (const [payload, target] of [
    [{ tag: "None" }, "Empty"],
    [some({ tag: "Err", value: 1 }), "Failure"],
    [some({ tag: "Ok", value: 1 }), "Success"],
  ]) {
    db.createInstance(m, target, { seed: 1 });
    const send = () => db.dispatchEvent(m, target, { kind: "Try", payload });
    assert.equal(state(target).excluded, target === "Success");
    if (target === "Success") assert.throws(send, RefinementError);
    else assert.equal(send().state.tag, target);
  }
});

test("only supported caller aliases supply the extra condition", async t => {
  const { plan } = await check(t, `module Scale
version 1
type Weight = Nat where self >= 12
type Rounded = Nat where self + 1 >= 13
external Lab { send readonly weigh(timeout: Duration) -> Seen(Weight) | TimedOut }
event { Manual(Weight) Estimate(Rounded) }
states v1 { Waiting terminal Done(Nat) }
machine Scale(seed: Weight) uses Lab {
  init() => { send Lab.weigh(timeout: 3s) enter Waiting }
  state Waiting {
    on Manual(n) => enter Done(n)
    on Estimate(n) => enter Done(n)
    on Lab.weigh::Seen(n) => enter Done(n)
    on Lab.weigh::TimedOut => enter Done(seed)
  }
}`);
  assert.deepEqual(plan.handlers.filter(h => h.inputNumbers).map(h => h.event), ["Manual"]);
});

test("a stronger suggested threshold must follow from the whole input validator", async t => {
  const { plan,file } = await check(t, gauge);
  const h = plan.handlers.find(h => h.event === "Set");
  const original = h.inputNumbers;
  // This would make every checked transition preserve a lower bound
  // of 13. The generated validator really accepts 12.
  h.inputNumbers = "(and " + original + " (> " + h.vars["input.sample.units"] + " 12))";
  assert.throws(()=>induct(plan),/Decision coverage mismatch/);
  const strong=alteredPlan(gamma,file,p=>{p.handlers.find(k=>k.event==="Set").inputNumbers=h.inputNumbers;});
  assert.throws(() => induct(strong), /Failed to certify/);
  const misplaced=alteredPlan(gamma,file,p=>{
    delete p.handlers.find(k=>k.event==="Set").inputNumbers;
    p.handlers[0].inputNumbers="true";
  });
  assert.throws(() => induct(misplaced), /validated caller payload/);
});

test("an unused alias for an optional input cannot spoil another field's guard", async t => {
  const { plan } = await check(t, `module Generic
version 1
type Marker = Option<Int>
states v1 { terminal Yes terminal No }
machine Generic(x: Int, extra: Marker) {
  init() => if x > 0 { enter Yes } else { enter No }
}
`);
  assert.equal(plan.guards.checked, 1);
  assert.deepEqual(plan.handlers[0].slots, { "start.extra.#Some":"Int", "start.extra.#isSome":"Bool" });
});

test("named Option and Result inputs keep active refinements through a helper, a saved state and an event", async t => {
  const { plan, bindings:{tagsMachine:m}, db } = await check(t, `module Tags
version 1
type Positive = Nat where self > 0
type Ticket = Option<Positive>
type Gate = Result<Ticket, String>
type Decision = Gate
fn accepts(d: Decision) -> Bool {
  match d {
    Err(reason) => reason == "continue"
    Ok(slot) => match slot {
      Some(n) => n >= 2
      None => false
    }
  }
}
event { Submit(Decision) Copy }
states v1 { Holding(Decision) terminal Yes terminal No }
machine Tags(seed: Decision) {
  init() => enter Holding(seed)
  state Holding(old) {
    on Copy => if accepts(old) { enter Yes } else { enter No }
    on Submit(current) => match current {
      Err(reason) => if reason == "continue" { enter Yes } else { stay Holding(current) }
      Ok(slot) => match slot {
        None => stay Holding(current)
        Some(n) => if n >= 2 { enter Yes } else { enter No }
      }
    }
  }
}
`);
  assert.deepEqual(plan.gaps, []);
  assert.equal(plan.guards.checked, 2);
  const h = plan.handlers.find(h=>h.event==="Submit");
  const ok = h.vars["input.#isOk"], present = h.vars["input.#Ok.#isSome"];
  const zero = "(= " + h.vars["input.#Ok.#Some"] + " 0)";
  const script = plan.smt + "\n(assert " + h.domain + ")\n(assert " + h.inputNumbers + ")\n(assert " + zero + ")\n";
  assert.deepEqual(solve(script + [
    "(check-sat-assuming ("+ok+" "+present+"))",
    "(check-sat-assuming ("+ok+" (not "+present+")))",
    "(check-sat-assuming ((not "+ok+") "+present+"))",
  ].join("\n")), ["unsat","sat","sat"]);
  const some = n=>({tag:"Ok",value:{tag:"Some",value:n}});
  const none = {tag:"Ok",value:{tag:"None"}};
  for (const [seed,copy,submit] of [
    [none,"No","Holding"], [some(1),"No","No"], [some(2),"Yes","Yes"],
    [{tag:"Err",value:"continue"},"Yes","Yes"], [{tag:"Err",value:"wait"},"No","Holding"],
  ]) {
    const id = JSON.stringify(seed);
    db.createInstance(m,id,{seed});
    assert.equal(db.dispatchEvent(m,id,{kind:"Copy"}).state.tag,copy);
    db.createInstance(m,id+"-event",{seed:none});
    assert.equal(db.dispatchEvent(m,id+"-event",{kind:"Submit",payload:seed}).state.tag,submit);
  }
  assert.throws(()=>db.createInstance(m,"bad",{seed:some(0)}),RefinementError);
  db.createInstance(m,"fresh",{seed:none});
  assert.throws(()=>db.dispatchEvent(m,"fresh",{kind:"Submit",payload:some(0)}),RefinementError);
});

test("a whole-variant predicate stays outside the plain alias projection", async t => {
  const {plan,bindings:{refinedMachine:m},db} = await check(t, `module Refined
version 1
type Positive = Nat where self > 0
type Optional = Option<Positive>
type Small = Optional where match self { Some(n) => n < 7 None => true }
states v1 { terminal Yes terminal No }
machine Refined(x: Int, extra: Small) {
  init() => if x > 0 { enter Yes } else { enter No }
}
`);
  assert.equal(plan.guards.checked, 0);
  assert.deepEqual(plan.handlers[0].slots,{});
  db.createInstance(m,"ok",{x:1,extra:{tag:"None"}});
  assert.throws(()=>db.createInstance(m,"bad",{x:1,extra:{tag:"Some",value:7}}),RefinementError);
});
