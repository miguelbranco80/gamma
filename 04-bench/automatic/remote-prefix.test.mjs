import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkCommit} from "../../compiler/bin/model/remote-commit.mjs";
import {prefixProof} from "../../compiler/bin/model/remote-prefix-proof.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
const text=r=>remoteBranches(r.event,r,{compact:true}).join("\n");
async function inspect(t,source=sources.original) {
  const {file,dir}=fixture(t,source);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,undefined,dir)));
  const rows=checkedRemoteRules(report,report.digest).filter(r=>r.commit);
  assert.ok(rows.length,report.error);
  return {file,dir,digest:report.digest,rows};
}

test("the original reply and the lookup both use the last move before the triggering notice",async t=>{
  const {rows,dir,digest}=await inspect(t);
  assert.equal(rows.length,2);
  for (const row of rows) {
    const {proof,prefix,replacement}=row.commit;
    assert.ok(prefix,row.commit.valueLimit);
    assert.match(text(row),/First Notice where Notice.number > saved.notice/);
    assert.match(text(row),/next.yard = sent.order.yard = last Move.yard before this Notice \(otherwise saved.yard\)/);
    const [a,b,notice,last]=replacement.batch.before;
    assert.deepEqual([a.kind,b.kind,notice.kind,last.kind],["Move","Move","Notice","Move"]);
    assert.deepEqual(a,last);
    assert.notEqual(a.payload.yard,b.payload.yard);
    assert.deepEqual(replacement.batch.inbox,[a]);
    const expected={yard:b.payload.yard,notice:notice.payload.number};
    assert.deepEqual(replacement.state,{tag:"Sending",value:expected});
    assert.deepEqual(replacement.outbox.at(-1).payload,{serial:replacement.inputs[0].init.serial,order:expected});
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(solve(script),proof.expected);
    for (const edit of [
      c=>delete c.prefix, c=>delete c.replacement, c=>c.prefix.update.values.pop(),
      c=>c.replacement.outbox.at(-1).payload.order.yard=a.payload.yard,
      c=>c.replacement.batch.order[1].next.value.yard=b.payload.yard,
      c=>c.replacement.outbox.at(-1).timeoutMs++, c=>c.prefix.select.tests[0].op=">=",
      c=>c.replacement.batch.before.reverse()
    ]) {
      const copy=structuredClone(row);
      edit(copy.commit);
      assert.throws(()=>checkCommit(copy,digest));
    }
  }
});

test("altering the proposed comparison, recorded move or request admits a counterexample",async t=>{
  const {rows:[row],digest}=await inspect(t);
  for (const edit of [
    p=>p.select.tests[0].op=">=",
    p=>p.update.values[0].value.key="start.firstYard",
    p=>p.select.values.find(v=>v.field==="sent.order.yard").value.key="start.firstYard",
    p=>p.select.values.find(v=>v.field==="timeout").value.literal=5001,
    p=>p.source.callers[1].routes[1].updates["saved.latest"]="0"
  ]) {
    const copy=structuredClone(row.commit.prefix);
    edit(copy);
    const {script,expected}=prefixProof(digest,row.claim,row.commit.graph,copy);
    assert.ok(solve(script).some((x,i)=>x==="sat" && expected[i]==="unsat"));
  }
});

test("a different yard source, a reset threshold and ignoring moves are separate decisions",async t=>{
  const find=async id=>(await inspect(t,sources[id])).rows[0];
  const wrong=await find("7b01"),dispatch=wrong.commit.replacement;
  assert.match(text(wrong),/next.yard = last Move.yard before this Notice/);
  assert.match(text(wrong),/sent.order.yard = start.firstYard/);
  assert.notEqual(dispatch.state.value.yard,dispatch.outbox.at(-1).payload.order.yard);
  assert.match(text(await find("d08a")),/Notice.number > 0/);
  assert.match(text(await find("9bdd")),/Notice.number ≠ saved.notice/);
  assert.match(text(await find("a43e")),/Notice.number ≥ saved.notice/);
  assert.match(text(await find("612a")),/start.firstYard if any Move before this Notice/);
  assert.doesNotMatch(text(await find("7f9c")),/First Notice|Crew.dispatch pending/);
  assert.doesNotMatch(text(await find("f9ad")),/last Move/);
  assert.doesNotMatch(text(await find("48bf")),/First Notice/);
});

test("a failed test that changes the yard keeps the position proof but loses the value proof",async t=>{
  const source=sources.original.replace("stay Ready(log)","stay Ready(log with { yard: firstYard })");
  const {rows}=await inspect(t,source);
  for (const row of rows) {
    assert.equal(row.commit.status,"proved");
    assert.equal(row.commit.prefix,undefined);
    assert.match(row.commit.valueLimit,/induction did not hold/);
    assert.doesNotMatch(text(row),/last Move/);
    assert.match(text(row),/SQLite examples/);
  }
});

test("a host using the first of two moves on an otherwise untested history fails the review",async t=>{
  const {file}=fixture(t,sources.original), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let damaged=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    const pending=this.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
      .map(x=>JSON.parse(x.event_json));
    const result=dispatch.call(this,m,id,event,...args);
    if (event.kind==="Crew.dispatch::Issued" && pending.map(e=>e.kind).join()==="Move,Move,Notice,Move") {
      damaged+=this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.order.yard',?) WHERE status='Pending'")
        .run(pending[0].payload.yard).changes;
    }
    return result;
  });
  const result=await remoteRules(gamma,file);
  assert.ok(damaged);
  assert.equal(result.status,"disagreement",result.error);
  assert.deepEqual(checkedRemoteRules(result,result.digest),[]);
});

const meter=`module MeterLog
version 1
type Panel { limit: Int, channel: String, active: Bool }
type Sample { level: Int, channel: String, active: Bool }
event {
  Route { channel: String, active: Bool }
  Reading { level: Int }
}
external Journal {
  send readonly limit(room: String, timeout: Duration) -> Loaded(Int) | TimedOut
  send record(room: String, sample: Sample, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 {
  Loading
  Armed(Panel)
  Writing(Sample)
  terminal End
}
machine MeterLog(room: String) uses Journal {
  init() => {
    send Journal.limit(room, timeout: 1s)
    enter Loading
  }
  state Loading {
    defer Route
    defer Reading
    on Journal.limit::Loaded(value) => enter Armed(Panel { limit: value, channel: room, active: false })
    on Journal.limit::TimedOut => enter End
  }
  state Armed(panel) {
    on Route(r) => stay Armed(panel with { channel: r.channel, active: r.active })
    on Reading(x) => {
      if x.level >= panel.limit {
        stay Armed(panel)
      } else {
        let s = Sample { level: x.level, channel: panel.channel, active: panel.active }
        send Journal.record(room, s, timeout: 4s)
        enter Writing(s)
      }
    }
  }
  state Writing(sample) {
    defer Route
    ignore Reading
    on Journal.record::{Saved | TimedOut | UncertainCrash} => enter End
  }
}`;

test("a meter uses the other comparison direction, a Boolean and a different disposition per later input",async t=>{
  const {file,dir,rows:[row]}=await inspect(t,meter);
  assert.match(text(row),/First Reading where Reading.level < reply/);
  assert.match(text(row),/next.active = sent.sample.active = last Route.active before this Reading/);
  assert.match(text(row),/Later Route inputs stay buffered/);
  assert.match(text(row),/Later Reading inputs are ignored/);
  const {bindings:{meterLogMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>42});
  t.after(()=>db.close());
  const id="meter", room="booth", send=e=>db.dispatchEvent(m,id,e);
  const claim=()=>db.claimPendingOutbox(id,42,m.protocol.command)[0];
  db.createInstance(m,id,{room});
  const read=claim();
  const route=(channel,active)=>({kind:"Route",payload:{channel,active}});
  const level=level=>({kind:"Reading",payload:{level}});
  const last=route("right",false), inputs=[];
  for (let i=0;i<63;i++) inputs.push(route("track-"+i,i%3===0),level(i));
  inputs.push(route("left",true),level(0),level(-1),last,level(-2));
  for (const [i,e] of inputs.entries()) assert.equal(send({...e,eventId:String(i)}).deferred,true);
  const out=send({kind:"Journal.limit::Loaded",payload:0,attemptId:read.attemptId,claimGen:read.claimGen});
  const sample={level:-1,channel:"left",active:true};
  assert.deepEqual(out.state,{tag:"Writing",value:sample});
  assert.deepEqual(db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
    .map(x=>JSON.parse(x.event_json)),[last]);
  const q=claim();
  assert.deepEqual(q.payload,{room,sample});
  assert.equal(q.timeoutMs,4000);
  const summary=execFileSync(gamma,["review",file,"--decisions","--out",join(dir,"decision")],
    {encoding:"utf8",timeout:180000});
  assert.match(summary,/First Reading where Reading.level < reply/);
  assert.doesNotMatch(summary,/Route then Reading/);
});
