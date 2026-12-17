// The earliest instrument agreeing with the new reading must be named.
// All observations come from actual compiled handlers and SQLite rows.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines,valueText} from "../../compiler/bin/model/event-rule-text.mjs";
import {eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {optionsMatch} from "../../compiler/bin/model/event-options.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const assay=`module Assay
version 1
type Reading { instrument_id: String, value: Int }
type Pair { first: Reading, second: Option<Reading> }
type Choice = Skip | Retain | Escalate | Agree(Reading)
event { Measure { instrument_id: String, value: Int, channel: String } }
external Lab {
  send verify(source: String, peer: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
fn choose(p: Pair, x: Reading) -> Choice {
  if x.instrument_id == p.first.instrument_id { Skip }
  else {
    match p.second {
      None => if x.value == p.first.value { Agree(p.first) } else { Retain }
      Some(y) => if x.instrument_id == y.instrument_id { Skip }
        else { if x.value == p.first.value { Agree(p.first) }
               else { if x.value == y.value { Agree(y) } else { Escalate } } }
    }
  }
}
states v1 { Checking(Pair) Filing terminal Manual terminal Complete }
machine Assay() uses Lab {
  init(first: Reading) => enter Checking(Pair { first: first, second: None })
  state Checking(p) {
    on Measure(m) => {
      let x = Reading { instrument_id: m.instrument_id, value: m.value }
      match choose(p, x) {
        Skip => stay Checking(p)
        Retain => stay Checking(p with { second: Some(x) })
        Escalate => enter Manual
        Agree(y) => {
          send Lab.verify(y.instrument_id, x.instrument_id, timeout: 5s)
          enter Filing
        }
      }
    }
  }
  state Filing {
    ignore Measure
    on Lab.verify::{Ok | TimedOut | UncertainCrash} => enter Complete
  }
}`;

const sourceOf=cells=>cells.find(c=>c.queue).values.find(v=>v.field==="sent.source")?.value;
const kept=cells=>cells.flatMap(c=>c.options??[]).find(o=>o.kind==="build");
async function inspect(t,code=assay) {
  const {file,dir}=fixture(t,code),plan=inductionPlan(gamma,file,undefined,{events:true});
  const {digest}=plan;
  const run=JSON.parse(JSON.stringify(await eventRules(gamma,file,digest,dir)));
  const [row]=checkedRules(run,digest);
  assert.ok(row?.complete,run.error??run.rows[0].reason);
  const proof=join(dir,row.proof.file);
  assert.equal(hash(readFileSync(proof)),row.proof.digest);
  assert.deepEqual(execFileSync("z3",[proof],{encoding:"utf8"}).trim().split("\n"),row.proof.expected);
  const h=plan.handlers.find(h=>h.event==="Measure");
  const p=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"standalone",nowMs:()=>1});
  t.after(()=>db.close());
  let trials=0;
  function measure(...readings) {
    const id=String(++trials);
    db.createInstance(p.machine,id,{first:{instrumentId:"A",value:11}});
    for (const [i,[instrumentId,value]] of readings.entries())
      db.dispatchEvent(p.machine,id,{kind:"Measure",eventId:"t"+i,payload:{instrumentId,value,channel:"east"}});
    const requests=db.db.prepare("SELECT kind,payload_json FROM outbox WHERE instance_id=?").all(id);
    return {state:db.getState(id).state,queued:requests.map(r=>[r.kind,JSON.parse(r.payload_json)])};
  }
  return {measure,row,plan,h,p,run,cells:row.claim.cells,text:eventRuleLines(run,digest).join("\n")};
}

test("a fresh optional record and two different earlier witnesses survive independent replay",async t=>{
  const {measure,cells,row,text}=await inspect(t);
  assert.equal(row.targets,5);
  assert.deepEqual(row.proof.expected,["sat","sat","sat","sat","sat","unsat"]);
  assert.ok(cells.every(c=>!c.unknown.length));
  assert.match(text,/next.second = Some\(\{ instrument_id = input.instrument_id, value = input.value \}\)/);
  assert.equal(valueText(sourceOf(cells),"String"),
    "(saved.first.instrument_id if input.value = saved.first.value, else saved.second.value.instrument_id)");
  assert.deepEqual(row.examples.filter(e=>e.request).map(e=>e.target.part).sort(),[0,1]);
  const first={instrumentId:"A",value:11}, second={instrumentId:"B",value:12};
  const stored={first,second:{tag:"Some",value:second}};
  const hold=measure(["B",12]);
  assert.deepEqual(hold,{state:{tag:"Checking",value:stored},queued:[]});
  const construction=cells.find(c=>c.options?.some(o=>o.kind==="build"));
  const vars={input:{...second,channel:"east"}};
  assert.ok(optionsMatch(construction,vars,{saved:stored}));
  assert.ok(!optionsMatch(construction,vars,{saved:{first,second:{tag:"Some",value:vars.input}}}));
  const cases=[
    [[["B",11]],"A","B"],[[["B",12],["C",11]],"A","C"],[[["B",12],["C",12]],"B","C"],
    [[["B",12],["B",11],["D",12]],"B","D"]
  ];
  for (const [samples,source,peer] of cases) {
    const saved=samples.length===1?{first,second:{tag:"None"}}:stored;
    assert.equal(valueAt(sourceOf(cells),{saved,input:{value:samples.at(-1)[1]}}),source);
    assert.deepEqual(measure(...samples),{state:{tag:"Filing"},queued:[["Lab.verify",{source,peer}]]});
  }
  assert.deepEqual(measure(["B",12],["C",13]),{state:{tag:"Manual"},queued:[]});
});

test("a missing field, wrong witness, ordinal or unguarded optional payload cannot pass",async t=>{
  const {cells,plan,h,p,run}=await inspect(t);
  const changed=edit=>{
    const copy=structuredClone(cells);
    edit(copy);
    proveCases(plan,h,copy);
  };
  assert.throws(()=>changed(c=>kept(c).values.pop()),/Incomplete optional/);
  assert.throws(()=>changed(c=>kept(c).values[0].value.key="input.channel"),/conflicting/);
  assert.throws(()=>changed(c=>sourceOf(c).formula[3]=sourceOf(c).formula[2]),/conflicting/);
  assert.throws(()=>changed(c=>sourceOf(c).formula[3]=0),/type/);
  assert.throws(()=>changed(c=>sourceOf(c).formula[3]=["field","input.value","string"]),/decision formula/);
  // This tautology would be allowed by a raw equality over unconstrained
  // payload variables. The second reading can still be absent on this exit.
  const unsafe=c=>{
    const value=sourceOf(c),field=value.formula[3];
    const test=["and",value.formula[1],["=",field,field]];
    value.formula[1]=test;
    c.find(x=>x.queue).calculation.test=test;
  };
  assert.throws(()=>changed(unsafe),/conflicting/);
  const partial=structuredClone(h);
  delete partial.routes[1].updates["saved.second.#Some.value"];
  assert.throws(()=>proveCases(plan,partial,cells),/Missing optional/);
  const amended=eventRule(plan,p,partial).claim.cells[1];
  assert.deepEqual(amended.unknown,["saved.second"]);
  assert.equal(amended.options,undefined);
  sourceOf(run.rows[0].claim.cells).formula[2][1]="input.channel";
  assert.deepEqual(checkedRules(run,plan.digest),[]);
});

test("a legal helper edit can make the named source disagree with the measurement",async t=>{
  const code=assay.replace("Agree(y) } else { Escalate","Agree(p.first) } else { Escalate");
  const {cells,row,measure}=await inspect(t,code);
  assert.equal(row.targets,4);
  assert.deepEqual(sourceOf(cells),{key:"saved.first.instrument_id"});
  assert.deepEqual(measure(["B",12],["C",12]).queued,[["Lab.verify",{source:"A",peer:"C"}]]);
});

test("use literal strings when justified and keep a three-way text choice open",async t=>{
  const app=x=>assay.replace("Lab.verify(y.instrument_id,","Lab.verify("+x+",");
  const a=await inspect(t,app('if x.value == 11 { "fixed" } else { "other" }'));
  assert.equal(valueText(sourceOf(a.cells),"String"),'("fixed" if input.value = 11, else "other")');
  assert.deepEqual(a.measure(["B",12],["C",12]).queued,[["Lab.verify",{source:"other",peer:"C"}]]);
  const b=await inspect(t,app('if x.value < 0 { "low" } else { if x.value == 0 { "zero" } else { "high" } }'));
  assert.deepEqual(b.cells.find(c=>c.queue).unknown,["sent.source"]);
  assert.equal(sourceOf(b.cells),undefined);
});

for (const [part,mutation] of [
  ["second reading","UPDATE envelopes SET state_json=json_set(state_json,'$.value.second.value.instrumentId','X') "+
    "WHERE json_extract(state_json,'$.value.second.tag')='Some'"],
  ["chosen witness","UPDATE outbox SET payload_json=json_set(payload_json,'$.source','X')"]
]) test("altering the stored "+part+" invalidates the report",async t=>{
  const {file}=fixture(t,assay), {digest}=inductionPlan(gamma,file);
  const dispatch=SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    this.db.exec(mutation);
    return result;
  });
  const run=await eventRules(gamma,file,digest);
  assert.equal(run.status,"disagreement",run.error);
  assert.deepEqual(checkedRules(run,digest),[]);
});
