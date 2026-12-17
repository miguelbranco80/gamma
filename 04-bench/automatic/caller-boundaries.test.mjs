import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {callerExits} from "../../compiler/bin/model/caller-exits.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {program} from "../../compiler/bin/model/compare.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {sources,verify} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const gauge=`module Clip
version 1
type Level = Nat where self <= 31337
event { Next { number: Level } Bump }
states v1 { At(Level) terminal Released }
machine Calibration(first: Level) {
 init() => enter At(first)
 state At(level) {
  on Next(x) => if x.number > level { enter Released } else { stay At(level) }
  on Bump => stay At(level)
 }
}`;

function proof(dir,row) {
  const {proof}=row.closed;
  const file=join(dir,proof.file);
  assert.equal(hash(readFileSync(file)),proof.digest);
  assert.deepEqual(proof.expected,["sat","sat","unsat"]);
  assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
}

// Supply zero observed paths. The new search must reach the checkpoint
// from scratch. It may never install a hand-picked state in SQLite.
async function find(t,text,status="sampled") {
  const {dir,file}=fixture(t,text);
  const p=await program(gamma,file);
  const waits=callerExits(p,liveWork(gamma,p));
  const result=await waits.check(gamma,file,dir);
  assert.equal(result.status,status,result.error);
  const [row]=result.rows;
  if (row.closed) proof(dir,row);
  return {row,result,file};
}

for (const [source,edge,near] of [
  [gauge,31337,31336],
  [gauge.replace("Nat where self <= 31337","Int where self >= -333")
    .replace("x.number >","x.number <"),-333,-332],
]) test("both sides of a declared calibration limit "+edge,async t=>{
  const {row,file}=await find(t,source);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:edge}]);
  assert.equal(row.closed.sample.before.context.first,edge);
  const {machine:m}=await enforcedProgram(gamma,file);
  const s=new SqliteGammaStore({dbPath:":memory:",bootId:"a",nowMs:()=>1});
  try {
    for (const [id,first] of [["near",near],["edge",edge]]) {
      s.createInstance(m,id,{first});
      s.dispatchEvent(m,id,{kind:"Bump"});
      const {state}=s.dispatchEvent(m,id,{kind:"Next",payload:{number:edge}});
      assert.equal(state.tag,id==="edge"?"At":"Released");
    }
  } finally { s.close(); }
});

test("success at the last legal notice consumes the remaining range",async t=>{
  verify();
  const {dir,file}=fixture(t,sources.original), limit=Number.MAX_SAFE_INTEGER;
  const text=execFileSync(gamma,["review",file,"--brief","--out","proof"],
    {cwd:dir,encoding:"utf8",timeout:120000});
  const report=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const [row]=report.evidence.currentExecutions.liveWork.callerExits.rows;
  assert.deepEqual(row.closed.facts,[{key:"saved.latest",value:limit,equal:true}]);
  assert.deepEqual(row.closed.sample.trace.map(x=>x.event),["init","Notice","Crew.dispatch::Issued","Notice"]);
  assert.equal(row.closed.sample.trace[1].input.event.payload.number,limit);
  assert.equal(row.exit.after.pending[0],"Crew.dispatch");
  proof(join(dir,"proof/current"),row);
  assert.match(text,/Idle in Ready with saved.latest = 9007199254740991. No series of calls/);

  const {machine:m}=await enforcedProgram(gamma,file);
  const s=new SqliteGammaStore({dbPath:":memory:",bootId:"b",nowMs:()=>0});
  const send=event=>s.dispatchEvent(m,"id",event);
  const notice=number=>send({kind:"Notice",payload:{number}});
  try {
    s.createInstance(m,"id",{serial:"T",firstYard:"A"});
    for (const number of [limit-1,limit]) {
      assert.equal(notice(number).state.tag,"Sending");
      const [{attemptId,claimGen}]=s.claimPendingOutbox("id",0,m.protocol.command);
      const done=send({kind:"Crew.dispatch::Issued",payload:"actual",attemptId,claimGen});
      assert.equal(done.state.value.latest,number);
    }
    assert.equal(send({kind:"Move",payload:{yard:"B"}}).state.value.yard,"B");
    for (const number of [limit,0,limit-1]) assert.equal(notice(number).state.tag,"Ready");
    assert.deepEqual(s.claimPendingOutbox("id",0,m.protocol.command),[]);
  } finally { s.close(); }
});

test("a reset or equality exit remains open, and a type alone cannot supply the wait",async t=>{
  for (const changed of [
    gauge.replace("At(first)","At(0)"),
    gauge.replace("on Bump => stay At(level)","on Bump => stay At(0)"),
    gauge.replace("x.number >","x.number >="),
    sources.a43e,
  ]) assert.equal((await find(t,changed)).row.closed,undefined);
});

test("a changed SQLite checkpoint cannot establish the endpoint",async t=>{
  const proto=SqliteGammaStore.prototype, create=proto.createInstance;
  let changed=0;
  t.mock.method(proto,"createInstance",function(m,id,args,...rest) {
    if (args.first===31337) { args={first:31336}; changed++; }
    return create.call(this,m,id,args,...rest);
  });
  const {row,result}=await find(t,gauge,"disagreement");
  assert.match(result.disagreement.reason,/Stored state or context differs/);
  assert.ok(changed>0);
  assert.equal(row.closed,undefined);
});

test("across every recall version three edits permit another notice and one closes much sooner",async t=>{
  verify();
  const open=[],wider=[];
  for (const [id,source] of Object.entries(sources)) {
    const {row}=await find(t,source);
    if (!row.closed) { open.push(id); continue; }
    if (row.closed.wider) {
      wider.push(id);
      assert.deepEqual(row.closed.facts,[{key:"saved.latest",value:1,equal:true}]);
      assert.deepEqual(row.closed.wider.condition,{key:"saved.latest",op:"!=",value:0});
    } else {
      assert.deepEqual(row.closed.facts,[{key:"saved.latest",value:Number.MAX_SAFE_INTEGER,equal:true}],id);
    }
  }
  assert.deepEqual(open.sort(),["9bdd","a43e","d08a"]);
  assert.deepEqual(wider,["7f9c"]);
});

test("three edits can really send another order after the highest number",async t=>{
  const high=Number.MAX_SAFE_INTEGER;
  for (const [id,next] of [["a43e",high],["9bdd",5],["d08a",high]]) {
    const {file}=fixture(t,sources[id]);
    const {machine:m}=await enforcedProgram(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"c",nowMs:()=>1});
    try {
      store.createInstance(m,"id",{serial:"S",firstYard:"A"});
      const post=number=>store.dispatchEvent(m,"id",{kind:"Notice",payload:{number}});
      post(high);
      const [{attemptId,claimGen}]=store.claimPendingOutbox("id",1,m.protocol.command);
      const ack=store.dispatchEvent(m,"id",{kind:"Crew.dispatch::Issued",attemptId,claimGen,payload:"ticket"});
      assert.equal(ack.state.value.latest,id==="d08a"?0:high);
      assert.equal(post(next).state.tag,"Sending");
      const [order]=store.claimPendingOutbox("id",1,m.protocol.command);
      assert.equal(order.kind,"Crew.dispatch");
      assert.equal(order.payload.order.notice,next);
    } finally { store.close(); }
  }
});
