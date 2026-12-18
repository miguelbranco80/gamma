import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {test} from "node:test";
import {ArithmeticError,ProtocolError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkSourceAssignments} from "../../compiler/bin/model/assignment-source.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {checkSourceGuards as compare} from "../../compiler/bin/model/guard-source.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

async function run(t,prefix,type="Int",args="v: Int") {
  const {file,dir}=fixture(t,`module Meter
version 1
type Positive = Int where self > 0
type Wrapped = Positive
type Box {q: Positive}
external Api { send readonly probe(x: ${type}, timeout: Duration) -> Ack | TimedOut }
states v1 { Waiting(Int) terminal Done }
machine Meter(${args}) uses Api {
  init() => {
    ${prefix}
    if v == 0 { enter Waiting(1) } else { enter Waiting(2) }
  }
  state Waiting(s) { on Api.probe::{Ack|TimedOut} => enter Done }
}`);
  const plan=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  const result=compare(plan,dir);
  const answers=execFileSync("z3",[join(dir,result.proof.file)],{encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(answers,result.proof.expected);
  const {machine}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>10});
  t.after(()=>db.close());
  function commit(input,error) {
    if (!error) return db.createInstance(machine,"ok",input);
    assert.throws(()=>db.createInstance(machine,"blocked",input),error);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM envelopes WHERE id='blocked'").get().n,0);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox WHERE instance_id='blocked'").get().n,0);
  }
  return {plan,result,answers,commit,select:input=>machine.init(input,()=>1,10,input).nextState.value};
}

test("a prior failing argument or borrowed computation prevents the source guard from running",async t=>{
  for (const [prefix,type,error] of [
    ["send Api.probe(1/(v-v),timeout:1s)","Int",ArithmeticError],
    ["send Api.probe(timeout:1s,x:v-v)","Positive",RefinementError],
    ["if let Some(n)=Some(v) { let bad=1/(n-n) }","Int",ArithmeticError],
  ]) {
    const {plan,result,answers,select,commit}=await run(t,prefix,type);
    for (const v of [0,1]) {
      assert.throws(()=>select({v}),error);
      commit({v},error);
    }
    assert.deepEqual(answers,["unsat","unsat"]);
    assert.equal(result.checked,0);
    assert.equal(checkSourceAssignments(plan).checked,0);
    plan.handlers[0].routes[0].when="false";
    assert.equal(compare(plan).checked,0);
  }
});

test("a nested failure only masks the executions evaluating it",async t=>{
  const {plan,result,select,commit}=await run(t,
    "if let Some(n)=gate { send Api.probe(1/(n-n),timeout:1s) }","Int","v:Int, gate:Option<Int>");
  const blocked={v:1,gate:{tag:"Some",value:7}},ok={v:1,gate:{tag:"None"}};
  assert.throws(()=>select(blocked),ArithmeticError);
  commit(blocked,ArithmeticError);
  assert.equal(select(ok),2);
  commit(ok);
  assert.equal(result.checked,1);
  const h=plan.handlers[0],r=h.routes[0],gate=h.vars["start.gate.#isSome"];
  r.when="(or "+r.when+" "+gate+")";
  assert.equal(compare(plan).checked,1);
  r.when="true";
  assert.throws(()=>compare(plan),CoverageError);
});

test("post-selection protocol validation cannot mask a genuine branch disagreement",async t=>{
  for (const [call,type,error] of [
    ["v-v,timeout:1s","Wrapped",RefinementError],
    ["Box {q:v-v},timeout:1s","Box",RefinementError],
    ["v,timeout:v-v","Int",ProtocolError],
  ]) {
    const {plan,result,answers,select,commit}=await run(t,"send Api.probe("+call+")",type);
    for (const v of [0,1]) {
      assert.equal(select({v}),v+1);
      commit({v},error);
    }
    assert.deepEqual(answers,["sat","unsat"]);
    assert.equal(result.checked,1);
    if (error===RefinementError) assert.equal(checkSourceAssignments(plan).checked,0);
    plan.handlers[0].routes[0].when="false";
    assert.throws(()=>compare(plan),CoverageError);
  }
});
