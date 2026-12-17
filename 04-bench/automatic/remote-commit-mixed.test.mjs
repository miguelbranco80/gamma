import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkCommit} from "../../compiler/bin/model/remote-commit.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
async function inspect(t,text) {
  const {dir,file}=fixture(t,text), {bindings,digest}=await compile(gamma,file);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,digest,dir)));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRemoteRules(report,digest).filter(r=>r.buffered);
  return {dir,digest,rows,m:bindings.recallMachine};
}

test("the two successful replies cover a marked position anywhere in the inbox",async t=>{
  const {dir,digest,rows}=await inspect(t,sources.original);
  assert.deepEqual(rows.map(r=>r.event),["Crew.dispatch::Issued","Crew.find::Found"]);
  for (const row of rows) {
    const {status,proof,graph,extended}=row.commit;
    assert.equal(status,"proved",row.commit.reason);
    assert.deepEqual(graph[0].routes.map(r=>[r.caller,r.entered,r.retain]),[
      ["Move",false,undefined],["Notice",true,["Move","Notice"]],["Notice",false,undefined]
    ]);
    const text=remoteBranches(row.event,row).join("\n");
    assert.match(text,/any number of earlier Move and Notice inputs/);
    assert.match(text,/first Notice to enter Sending → commit Sending/);
    assert.match(text,/later inputs stay buffered/);
    assert.equal(extended.length,3);
    for (const {batch:{order,before,inbox}} of extended) {
      assert.equal(before.length,4);
      assert.equal(order.length,5);
      const entry=order.findIndex((d,i)=>i && d.entered);
      assert.ok(entry===1 || entry===2);
      assert.deepEqual(inbox,before.slice(entry));
      assert.deepEqual(order.slice(entry+1).map(x=>x.deferred),inbox.map(()=>true));
    }
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(solve(script),proof.expected);
    const positions=[...Array(6).fill(["sat","unsat"]).flat(),"unsat"];
    const payloads=["sat","unsat","sat","unsat","sat","unsat","sat","sat"];
    assert.deepEqual(proof.expected,[...positions,...payloads]);
    // Change the step relation alone. The tag and work still match, but
    // dropping a later Move violates membership for a particular position.
    const drop=script.replace("(ite (= mark (+ taken 1)) 1 held)","(ite (= mark (+ taken 1)) 0 held)");
    assert.notEqual(drop,script);
    assert.ok(solve(drop).some((x,i)=>x==="sat" && proof.expected[i]==="unsat"));
    for (const edit of [
      x=>x.graph[0].routes[1].retain.shift(), x=>x.extended.pop(),
      x=>x.extended[0].batch.inbox.reverse(), x=>x.extended[1].batch.order[3].deferred=false,
    ]) {
      const copy=structuredClone(row);
      edit(copy.commit);
      assert.throws(()=>checkCommit(copy,digest));
    }
  }
});

test("each later event is retained or ignored according to the entered state",async t=>{
  for (const [id,keep,drop] of [["48bf","Move","Notice"],["f9ad","Notice","Move"]]) {
    const {rows}=await inspect(t,sources[id]);
    const row=rows.find(r=>r.event==="Crew.find::Found");
    assert.equal(row.commit.status,"proved",row.commit.reason);
    const entry=row.commit.graph[0].routes.find(r=>r.entered);
    assert.deepEqual(entry.retain,[keep]);
    const text=remoteBranches(row.event,row).join("\n");
    assert.ok(text.includes("later "+keep+" inputs stay buffered"));
    assert.ok(text.includes("later "+drop+" inputs ignored"));
    for (const trial of row.commit.extended) {
      const {before,order,inbox}=trial.batch;
      const i=order.findIndex((d,i)=>i && d.entered);
      assert.deepEqual(inbox,before.slice(i).filter(x=>x.kind===keep));
    }
  }
});

const notice=number=>({kind:"Notice",payload:{number}});
const move=yard=>({kind:"Move",payload:{yard}});

// Check actual queue contents, dispatch arguments and the last ticket
// in independent shop histories. No generated samples.
function exercise(m,events,search) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"fixed",nowMs:()=>50});
  const send=e=>db.dispatchEvent(m,"shop",e);
  const claim=()=>{
    const rows=db.claimPendingOutbox("shop",50,m.protocol.command);
    assert.equal(rows.length,1);
    return rows[0];
  };
  const reply=({kind,attemptId,claimGen},tag,value)=>
    send({kind:kind+"::"+tag,attemptId,claimGen,...value && {payload:value}}).state;
  try {
    db.createInstance(m,"shop",{serial:"B17",firstYard:"River"});
    send({...notice(50),eventId:"first"});
    if (search) reply(claim(),"TimedOut");
    for (const [i,x] of events.entries()) assert.equal(send({...x,eventId:"item-"+i}).deferred,true);
    let todo=events, latest=50, yard="River";
    for (let round=0;round<=events.length;round++) {
      const work=claim();
      if (search && !round) {
        assert.equal(work.kind,"Crew.find");
        assert.deepEqual(work.payload,{serial:"B17",notice:50});
      } else {
        assert.equal(work.kind,"Crew.dispatch");
        assert.deepEqual(work.payload,{serial:"B17",order:{notice:latest,yard}});
      }
      const ticket="T"+latest;
      const state=reply(work,work.kind==="Crew.find"?"Found":"Issued",ticket);
      const first=todo.findIndex(x=>x.kind==="Notice" && x.payload.number>latest);
      for (const x of first<0?todo:todo.slice(0,first)) if (x.kind==="Move") yard=x.payload.yard;
      if (first>=0) latest=todo[first].payload.number;
      todo=first<0?[]:todo.slice(first+1);
      const pending=db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all();
      assert.deepEqual(pending.map(x=>JSON.parse(x.event_json)),todo);
      if (first<0) {
        assert.deepEqual(state,{tag:"Ready",value:{latest,yard,ticket}});
        assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status='Pending'").get().n,0);
        return;
      }
      assert.deepEqual(state,{tag:"Sending",value:{notice:latest,yard}});
    }
    assert.fail("did not drain the finite queue");
  } finally { db.close(); }
}

test("moves and skipped notices on both sides of the first effective dispatch",async t=>{
  const {file}=fixture(t,sources.original), {bindings:{recallMachine:m}}=await compile(gamma,file);
  for (const search of [false,true]) for (const n of [0,1,17,71]) {
    const prefix=Array.from({length:n},(_,i)=>i%2?notice(50-i%40):move("Bay "+i));
    exercise(m,prefix,search);
    exercise(m,[...prefix,notice(90),move("Hill"),notice(90),notice(181),...prefix,move("Hill")],search);
  }
});

for (const [name,sql] of [
  ["lose later jobs","DELETE FROM deferred_inbox"],
  ["change later jobs","UPDATE deferred_inbox SET event_json=json_set(event_json,'$.payload.yard','other')"],
]) test("a host change only on long queues withdraws the entire account · "+name,async t=>{
  const {file}=fixture(t,sources.original);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let damaged=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    const hurt=event.kind==="Crew.dispatch::Issued" &&
      this.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n===4;
    const out=dispatch.call(this,m,id,event,...args);
    if (hurt) damaged+=this.db.prepare(sql).run().changes;
    return out;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(damaged);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});
