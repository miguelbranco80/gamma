import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,ProtocolError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {gamma} from "./choice-cases.mjs";

function machine(steps,{decl="",params="x: Int",args="v: Int",write=false,cut=false}={}) {
  const replies="Ack | TimedOut"+(write?" | UncertainCrash":"")+(cut?" | Expired":"");
  return `module Meter
version 1
${decl}
external Api {
  send ${write?"":"readonly "}probe(${params}, timeout: Duration${cut?", safe_until: Instant":""}) -> ${replies}
}
states v1 { Waiting(Int) terminal Done }
machine Meter(${args}) uses Api {
  init() => { ${steps} enter Waiting(11) }
  state Waiting(s) { on Api.probe::{${replies}} => enter Done }
}`;
}

async function run(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-assignment-admission-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"case.gamma");
  writeFileSync(file,source);
  const plan=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  const result=compare(plan,dir);
  const saved=readFileSync(join(dir,result.proof.file),"utf8");
  assert.deepEqual(execFileSync("z3",["-in"],{encoding:"utf8",input:saved}).trim().split(/\r?\n/),
    result.proof.expected);
  const {machine}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"probe",nowMs:()=>10});
  t.after(()=>db.close());
  const calls=[];
  const runner=createRunner(machine,db,{
    async execSend(call){calls.push(call);return {tag:"Ack"};},
    execEmit(){},
  });
  function create(id,args,error) {
    if (!error) return runner.create(id,args);
    assert.throws(()=>runner.create(id,args),error);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM envelopes WHERE id=?").get(id).n,0);
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox WHERE instance_id=?").get(id).n,0);
  }
  return {plan,result,db,runner,calls,create};
}

test("a dynamic invalid timeout blocks the entire decision, including an earlier send",async t=>{
  for (const [expr,write] of [["v-v",false],["v-v+2147483648",true],
      ["if v==1 { 0s } else { 2147483648ms }",false]]) {
    const src=machine("send Api.probe(8,timeout:1s) let d = "+expr+" send Api.probe(22,timeout:d)",{write});
    const {create,result}=await run(t,src);
    create("a",{v:0},ProtocolError);
    create("b",{v:1},ProtocolError);
    assert.deepEqual([result.checked,result.inactive,result.open],[0,5,0]);
    assert.ok(result.proof.expected.every(x=>x==="unsat"));
  }
});

test("the source duration controls the domain even if the projected timeout is corrupted",async t=>{
  const {plan,result,db,create}=await run(t,machine("send Api.probe(v, timeout:v)"));
  for (const v of [0,1,2147483647,2147483648])
    create(String(v),{v},v===0 || v>2147483647?ProtocolError:undefined);
  const rows=db.db.prepare("SELECT timeout_ms FROM outbox ORDER BY timeout_ms").all();
  assert.deepEqual(rows.map(r=>r.timeout_ms),[1,2147483647]);
  assert.equal(result.checked,3);
  const h=plan.handlers[0],s=h.routes[0].sends[0],v=h.vars["start.v"];
  s.timeout="(ite (= "+v+" 0) 11 "+v+")";
  assert.equal(compare(plan).checked,3);
  h.valid=h.domain="false";
  s.timeout="(ite (= "+v+" 2147483647) 0 "+v+")";
  assert.throws(()=>compare(plan),CoverageError);
});

test("an inactive send imposes no duration requirement on its sibling",async t=>{
  const src=machine("if let Some(n) = gate { send Api.probe(n, timeout:n-n) } "+
    "else { send Api.probe(7, timeout:2s) }",{args:"gate: Option<Int>"});
  const {create,db,result,plan}=await run(t,src);
  create("a",{gate:{tag:"Some",value:7}},ProtocolError);
  create("b",{gate:{tag:"None"}});
  assert.equal(db.db.prepare("SELECT timeout_ms FROM outbox").get().timeout_ms,2000);
  assert.deepEqual([result.checked,result.inactive,result.open],[3,2,0]);
  const [first,second]=plan.handlers[0].routes[0].sends;
  first.timeout="4";
  assert.equal(compare(plan).checked,3);
  second.when="false";
  assert.throws(()=>compare(plan),CoverageError);
});

test("an already reached cutoff permits queueing and expires before handoff",async t=>{
  const src=machine("send Api.probe(v, timeout:1ms, safe_until:now+v)",{cut:true});
  const {create,runner,calls,db,result,plan}=await run(t,src);
  for (const v of [-1,0,1]) {
    const id=String(v);
    create(id,{v});
    const row=db.db.prepare("SELECT status,safe_until_ms FROM outbox WHERE instance_id=?").get(id);
    assert.equal(row.status,"Pending");
    assert.equal(row.safe_until_ms,10+v);
    const r=await runner.pump(id);
    assert.equal(r.intentsExpired,Number(v<=0));
    assert.equal(db.getState(id).state.tag,"Done");
  }
  assert.deepEqual(calls.map(x=>x.instanceId),["1"]);
  assert.equal(result.checked,4);
  plan.handlers[0].routes[0].sends[0].safeUntil="0";
  assert.throws(()=>compare(plan),CoverageError);
});

test("mutually exclusive argument refinements leave no legal assignment",async t=>{
  const src=machine("send Api.probe(v,v,timeout:2s)",{
    decl:"type Positive = Int where self > 0\ntype Negative = Int where self < 0",
    params:"x: Positive, y: Negative",
  });
  const {create,result}=await run(t,src);
  for (const v of [-1,0,1]) create(String(v),{v},RefinementError);
  assert.deepEqual([result.checked,result.inactive,result.open],[0,4,0]);
});

test("a notification field named timeout still accepts zero",async t=>{
  const src=`module Note
version 1
external Events { emit log(timeout: Duration) }
states v1 { terminal Done(Int) }
machine Note(v:Int) uses Events {
  init() => { emit Events.log(v-v) enter Done(v) }
}`;
  const {create,result,db}=await run(t,src);
  create("a",{v:2});
  assert.equal(db.getState("a").state.value,2);
  assert.equal(result.checked,1);
});
