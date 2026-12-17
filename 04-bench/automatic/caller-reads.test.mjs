import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {callerActions,checkedActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {callerActionLines} from "../../compiler/bin/model/caller-action-text.mjs";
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
