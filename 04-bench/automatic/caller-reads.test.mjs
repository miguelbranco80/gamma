import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {callerActions,checkedActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {trace} from "../tint/bench.mjs";
import {cases} from "../tint/cases.mjs";
import {callerActionLines,readGroups} from "../../compiler/bin/model/caller-action-text.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"../tint",name),"utf8");
const baseline=read("tint.gamma");
const edited=id=>{
  const {from,to}=JSON.parse(read("edits.json")).find(r=>r.id===id);
  assert.equal(baseline.split(from).length,2);
  return baseline.replace(from,to);
};
async function review(t,source) {
  const {file,dir}=fixture(t,source), plan=inductionPlan(gamma,file);
  const rules=await eventRules(gamma,file,plan.digest,dir);
  const run=(hints=rules)=>callerActions(gamma,file,plan.digest,plan,hints);
  const report=await run();
  assert.equal(report.status,"proved",report.error);
  const claim=checkedActions(JSON.parse(JSON.stringify(report)),plan.digest);
  const summary=callerActionLines(report,plan.digest,true);
  return {file,dir,report,claim,summary,rules,run};
}

test("check every state, including the sign-off reached with two matching codes",async t=>{
  const {claim,report,summary,rules}=await review(t,baseline);
  assert.equal(claim.rows.length,15);
  assert.deepEqual(summary,["Discard · Ready/Measuring/Retry/Retint/SignOff → finish in Discarded."]);
  assert.deepEqual(claim.rows.filter(r=>r.kind==="read").map(r=>[r.state,r.event,r.operation,r.to]),
    ["Ready","Retry","Retint"].map(state=>[state,"Scan","Meter.read","Measuring"]));
  assert.deepEqual(claim.rows.filter(r=>r.kind==="handler").map(r=>[r.state,r.event]),[["SignOff","Release"]]);
  assert.equal(rules.rows[0].claim.cells.length,2);
  for (const [i,row] of claim.rows.entries()) {
    const actual=report.samples.find(s=>s.cell===i);
    if (row.kind==="handler") continue;
    assert.ok(actual);
    assert.deepEqual(actual.writes,[]);
    if (row.event==="Discard") {
      assert.equal(actual.result.tag,"Discarded");
      if (row.state==="Measuring") assert.deepEqual(actual.attempts.map(a=>a.status),["Cancelled"]);
    }
  }
  const text=callerActionLines(report,report.digest).join("\n");
  assert.match(text,/Scan in Ready or Retry or Retint → Measuring. Queues one read of Meter.read/);
  assert.match(text,/Measuring ignores Scan, Release/);
  assert.doesNotMatch(text,/Queues one Meter.read.*No other writes/);
  const stale=structuredClone(report);
  stale.samples.pop();
  assert.deepEqual(callerActionLines(stale,report.digest,true),[]);
});

test("an ignored discard leaves the read pending and is visible in the short report",async t=>{
  const {claim,report,file,dir,summary}=await review(t,edited("bfa83a573c71"));
  assert.deepEqual(summary,["Discard · Ready/Retry/Retint/SignOff → finish in Discarded. Ignored in Measuring."]);
  const i=claim.rows.findIndex(r=>r.state==="Measuring" && r.event==="Discard");
  assert.equal(claim.rows[i].kind,"ignore");
  const example=report.samples.find(s=>s.cell===i);
  assert.deepEqual(example.attempts.map(a=>a.status),["Pending"]);
  const {machine}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"paint",nowMs:()=>0});
  try {
    db.createInstance(machine,"test",{batch:"red",tolerance:2});
    db.dispatchEvent(machine,"test",{eventId:"chip",kind:"Scan",payload:{chip:"orange"}});
    const stop={eventId:"discard",kind:"Discard"};
    assert.equal(db.dispatchEvent(machine,"test",stop).state.tag,"Measuring");
    assert.equal(db.dispatchEvent(machine,"test",stop).duplicate,true);
    assert.deepEqual(db.db.prepare("SELECT status FROM outbox").all().map(r=>r.status),["Pending"]);
  } finally { db.close(); }
  const text=execFileSync(gamma,["review",file,"--brief","--out",join(dir,"audit")],{encoding:"utf8",timeout:90000});
  assert.ok(text.includes(summary[0]));
});

test("changing the declared read into a write in the outbox defeats the replay",async t=>{
  const {run}=await review(t,baseline);
  const proto=SqliteGammaStore.prototype, original=proto.persistTransitionInTx;
  proto.persistTransitionInTx=function(...args) {
    original.apply(this,args);
    this.db.exec("UPDATE outbox SET readonly=0 WHERE kind='Meter.read'");
  };
  try {
    const report=await run();
    assert.equal(report.status,"disagreement",report.error);
    assert.match(report.error,/SQLite|command|queued|outbox/i);
    assert.deepEqual(callerActionLines(report,report.digest,true),[]);
  } finally { proto.persistTransitionInTx=original; }
});

test("a changed timeout, the old chip sent, and the old chip saved have distinct proofs and histories",async t=>{
  for (const [id,state,key,rule,seen] of [
    ["95c7519bf715","Retint","shop",/Ready\/Retry 5s, Retint 1s/,["Sign off","Slate-B",29]],
    ["18e5901f9add","Retint","shop",/Retint 5s → Measuring\(saved.chip\)/,["Measuring","Slate-A",null]],
    ["8ff0ac2ddaf5","Retry","missing",/Retry 5s → Measuring\(input.chip\).*chip=saved\)/,["Sign off","Slate-B",12]],
  ]) {
    const {dir,file}=fixture(t,edited(id)), out=join(dir,"review");
    const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
    const r=JSON.parse(readFileSync(join(out,"report.json"))), report=r.evidence.callerActions;
    const plan=inductionPlan(gamma,file,report.digest,{events:true});
    const [group]=readGroups(report,plan.digest);
    assert.equal(group.length,id==="95c7519bf715" ? 1 : 2);
    assert.match(group.join("\n"),rule);
    for (const line of group) assert(text.includes(line) && line.length<=126,text);
    const {read}=report.claim.rows.find(x=>x.state===state && x.event==="Scan");
    assert.equal(read.status,"proved",read.reason);
    const {proof,decision,alternative:b,example:a}=read;
    const script=readFileSync(join(out,"current",proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.equal(execFileSync("z3",["-in"],{input:script,encoding:"utf8"}).trim(),"sat\nunsat");
    const h=plan.handlers.find(h=>h.from===state && h.event==="Scan");
    const fake=structuredClone(decision);
    fake.values.find(v=>v.field==="timeout").value.literal++;
    assert.throws(()=>proveCases(plan,h,[fake]),/conflicting event rule/);
    assert.deepEqual(b.inputs.slice(0,-1),a.inputs.slice(0,-1));
    assert.deepEqual(a.prior,b.prior);
    assert.notEqual(b.inputs.at(-1).event.payload.chip,a.inputs.at(-1).event.payload.chip);
    assert.equal(b.state.value===a.state.value,id==="18e5901f9add");
    assert.equal(b.request.payload.chip===a.request.payload.chip,id==="8ff0ac2ddaf5");
    assert.equal(b.request.timeoutMs,id==="95c7519bf715"?1000:5000);

    // Independently drive the public API through reopen with owner inputs.
    const {bindings}=await compile(gamma,file);
    const actual=(await trace(bindings,join(dir,"bench.db"),cases[key])).at(-1);
    assert.deepEqual(actual.board,seen);
    assert.deepEqual(actual.calls,id==="18e5901f9add" ? [] :
      [["Mix-81",id==="8ff0ac2ddaf5"?"Slate-A":"Slate-B",b.request.timeoutMs]]);
    // This script supplies B's measurement independently of what the
    // meter was asked for. If it answers the actual request for A, the
    // same program instead asks for another scan of B.
    if (id==="8ff0ac2ddaf5") {
      const answers=structuredClone(cases.missing);
      answers.at(-2).input.value.chip="Slate-A";
      const reply=(await trace(bindings,join(dir,"answer.db"),answers)).at(-1);
      assert.deepEqual(reply.calls,actual.calls);
      assert.deepEqual(reply.board,["Try again","Slate-B",null]);
    }
    assert.deepEqual(readGroups(report,"stale"),[]);
    b.request.timeoutMs++;
    assert.deepEqual(readGroups(report,plan.digest),[]);
    assert(!brief(r,out).includes(group[0]));
  }
});
