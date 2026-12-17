import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {callerExits,callerWaitLines,callerWaitText} from "../../compiler/bin/model/caller-exits.mjs";
import {callerInput} from "../../compiler/bin/model/caller-strategy-inputs.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {sources,verify} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const max=Number.MAX_SAFE_INTEGER;
const thermostat=`module ColdRoom version 1
type Temperature = Int where self >= 5 && self <= 8
event { Lower { celsius: Temperature } }
states v1 { Paused(Int) terminal Cooling(Temperature) }
machine Thermostat(target: Int) {
  init() => enter Paused(target)
  state Paused(t) {
    on Lower(e) => if e.celsius < t { enter Cooling(e.celsius) } else { stay Paused(t) }
  }
}`;

async function inspect(t,source,status="sampled") {
  const {dir,file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), work=liveWork(gamma,p);
  // No candidate prefixes supplied. Require both witnesses from init.
  const result=work.callerExits=await callerExits(p,work).check(gamma,file,dir);
  assert.equal(result.status,status,JSON.stringify(result));
  const [row]=result.rows;
  if (row.otherwise) {
    assert.equal(row.otherwise.status,"proved");
    rerunProof(row.otherwise,dir,["sat","unsat","sat"]);
  }
  return {row,result,work,machine:(await enforcedProgram(gamma,file,p)).machine};
}

test("the next notice suffices at every other idle checkpoint, including after a second replay",async t=>{
  verify();
  const {dir,file}=fixture(t,sources.original);
  const text=execFileSync(gamma,["review",file,"--brief","--out","proof"],{cwd:dir,encoding:"utf8",timeout:120000});
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const work=e.currentExecutions.liveWork, [row]=work.callerExits.rows;
  assert.deepEqual(work.rows.filter(r=>!r.live.length).map(r=>r.tag),["Ready"]);
  assert.notEqual(e.callerStrategies.status,"proved");
  assert.deepEqual(row.closed.facts,[{key:"saved.latest",value:max,equal:true}]);
  const {when,rule,example}=row.otherwise;
  assert.deepEqual(when,{key:"saved.latest",op:"!=",value:max});
  assert.deepEqual(rule.values,[{field:"input.number",from:"saved.latest",shift:1}]);
  assert.equal(example.commands[0].payload.order.notice,example.before.state.value.latest+1);
  assert.equal(example.commands[0].status,"Pending");
  rerunProof(row.closed,join(dir,"proof/current"),["sat","sat","unsat"]);
  rerunProof(row.otherwise,join(dir,"proof/current"),["sat","unsat","sat"]);
  for (const output of [text,callerWaitText(row,true)]) {
    assert.match(output,/saved.latest = 9007199254740991/);
    assert.match(output,/At any idle Ready with saved.latest < 9007199254740991, Notice\(number = saved.latest \+ 1\) queues Crew.dispatch\./);
  }

  const {machine:m}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"ok",nowMs:()=>17});
  t.after(()=>db.close());
  for (const latest of [12,777,max-1]) {
    const id=String(latest), context={serial:"R",firstYard:"A"};
    const send=event=>db.dispatchEvent(m,id,event);
    const notice=number=>send({kind:"Notice",payload:{number}});
    const move=yard=>send({kind:"Move",payload:{yard}});
    const claim=()=>db.claimPendingOutbox(id,17,m.protocol.command);
    const issued=({attemptId,claimGen})=>send({kind:"Crew.dispatch::Issued",attemptId,claimGen,payload:"ok"});
    db.createInstance(m,id,context);
    notice(7);
    const [first]=claim();
    move("B");
    notice(latest);
    move("C");
    notice(4);
    assert.equal(issued(first).state.tag,"Sending");
    const [second]=claim();
    assert.deepEqual(second.payload.order,{notice:latest,yard:"B"});
    const {state}=issued(second);
    assert.deepEqual(state,{tag:"Ready",value:{latest,yard:"C",ticket:"ok"}});
    assert.deepEqual(claim(),[]);
    assert.equal(db.db.prepare("SELECT count(*) n FROM deferred_inbox").get().n,0);
    const {event}=callerInput(rule,{context,state},17);
    assert.deepEqual(event,{kind:"Notice",payload:{number:latest+1}});
    assert.equal(send(event).state.tag,"Sending");
    const [third]=claim();
    assert.deepEqual(third.payload,{serial:"R",order:{notice:latest+1,yard:"C"}});
    const ack=issued(third);
    if (latest===max-1) {
      assert.throws(()=>callerInput(rule,{state:ack.state,context},17),/numeric range/);
      assert.equal(notice(max).state.tag,"Ready");
      assert.deepEqual(claim(),[]);
    }
  }
});

test("the thermostat input allows 5 to 8 only, even when a saved target is outside that range",async t=>{
  const {row,machine:m,work}=await inspect(t,thermostat);
  assert.deepEqual(row.closed.wider.condition,{key:"saved",op:"<=",value:5});
  assert.deepEqual(row.otherwise.when,{key:"saved",op:">",value:5});
  assert.deepEqual(row.otherwise.rule.values,[{field:"input.celsius",value:5}]);
  assert.match(callerWaitLines(work).join(" "),/saved > 5, Lower\(celsius = 5\) finishes in Cooling/);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"cold",nowMs:()=>0});
  t.after(()=>db.close());
  for (const target of [-max,0,5,6,8,100,max]) {
    const id=String(target);
    db.createInstance(m,id,{target});
    for (const celsius of target>5?[5]:[5,6,7,8]) {
      const {state}=db.dispatchEvent(m,id,{kind:"Lower",payload:{celsius}});
      assert.deepEqual(state,target>5?{tag:"Cooling",value:5}:{tag:"Paused",value:target});
    }
  }
});

test("a signed input can instead use the preceding number",async t=>{
  const source=thermostat.replace("type Temperature = Int where self >= 5 && self <= 8","").replaceAll("Temperature","Int");
  const {row}=await inspect(t,source);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:-max}]);
  const {rule}=row.otherwise;
  assert.deepEqual(rule.values,[{field:"input.celsius",from:"saved",shift:-1}]);
  const at=value=>callerInput(rule,{state:{tag:"Paused",value},context:{target:value}},0);
  assert.equal(at(-max+1).event.payload.celsius,-max);
  assert.throws(()=>at(-max),/numeric range/);
});

test("changing either proof, the call, the replay or the source hides the positive statement",async t=>{
  const {work,row}=await inspect(t,sources["7f9c"]);
  assert.deepEqual(row.otherwise.when,{key:"saved.latest",op:"==",value:0});
  assert.match(callerWaitLines(work).join(" "),/saved.latest = 0, Notice\(number = 1\)/);
  for (const change of [
    r=>r.closed.wider.condition.value++,
    r=>r.closed.proof.digest="changed",
    r=>r.otherwise.proof.expected.pop(),
    r=>r.otherwise.rule.event="Move",
    r=>r.otherwise.example.commands[0].payload.order.notice++,
    (_,w)=>w.digest="changed",
  ]) {
    const copy=structuredClone(work);
    change(copy.callerExits.rows[0],copy);
    assert.doesNotMatch(callerWaitLines(copy).join(" "),/At any idle/);
  }
});

test("no vacuous positive claim, overflowing input, blocked request or clock-dependent shortcut",async t=>{
  const twoEnds=`module Ends version 1
event { Step { n: Nat } }
states v1 { At(Nat) terminal Done }
machine Ends(start: Nat) {
  init() => enter At(start)
  state At(t) {
    on Step(e) => if t != 0 && e.n > t { enter Done } else { stay At(t) }
  }
}`;
  // t + 1 seems to work on t != 0 if an assumed caller domain
  // silently rules out the second trap at MAX.
  for (const source of [
    twoEnds,
    thermostat.replace("Paused(target)","Paused(5)"),
    thermostat.replace("e.celsius < t","e.celsius < t && t != 7"),
    thermostat.replace("e.celsius < t","e.celsius < t && now >= 1"),
    sources.original+'\ncontract { enforce allow on Crew.dispatch(id, order) => id != "blocked" }',
  ]) {
    const {row,work}=await inspect(t,source);
    assert.ok(row.closed);
    assert.equal(row.otherwise,undefined);
    assert.doesNotMatch(callerWaitLines(work).join(" "),/At any idle/);
  }
});

test("a changed pending request in the complementary run is a disagreement",async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=17 WHERE status='Pending' AND json_extract(payload_json,'$.order.notice')=1").run().changes;
    return result;
  });
  const {row,result,work}=await inspect(t,sources.original,"disagreement");
  assert.ok(changed>0 && row.closed);
  assert.equal(result.disagreement.check,"caller complement");
  assert.match(result.disagreement.reason,/SQLite queue differs/);
  assert.equal(row.otherwise,undefined);
  assert.deepEqual(callerWaitLines(work),[]);
});
