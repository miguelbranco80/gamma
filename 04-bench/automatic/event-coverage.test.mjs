import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {checkedEvents,countEvents,eventCoverageLines} from "../../compiler/bin/model/event-coverage.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const root=resolve(import.meta.dirname,"../.."),bin=join(root,"compiler/bin/gamma");
const pickup=join(root,"compiler/starter/machine/main.gamma");
const dispatch=join(root,"04-bench/auto-holdout/dispatch/dispatch.gamma");
const archive=x=>JSON.parse(JSON.stringify(x));
function temp(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-handler-count-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  if (source) writeFileSync(file,source);
  return {file,dir};
}
async function review(file) {
  const plan=inductionPlan(bin,file,undefined,{events:true}),p=await enforcedProgram(bin,file);
  const d=plan.digest;
  const e={eventRules:await eventRules(bin,file,d,undefined,{direct:true}),eventMultiple:await eventMultiple(bin,file,d)};
  e.eventCoverage=countEvents(plan,p,e);
  return {e:archive(e),d,plan,p};
}

test("count omitted or missing proofs against the full source and the emitted handlers",async()=>{
  const {e,d,plan,p}=await review(pickup);
  const r=checkedEvents(e,d);
  assert.deepEqual(r.totals,{handlers:2,alarms:0,exits:2,proved:2,resolved:2,replayed:2,complete:2,examples:2,fifo:0});
  assert.deepEqual(r.rows.map(x=>x.event),["Arrive","Collect"]);
  assert.equal(checkedEvents(e,"another"),undefined);
  for (const edit of [x=>x.eventCoverage.rows.pop(),x=>x.eventCoverage.totals.proved++,
    x=>x.eventRules.direct.pop(),x=>x.eventRules.direct[0].claim.cells[0].values.pop()]) {
    const changed=archive(e);
    edit(changed);
    assert.equal(checkedEvents(changed,d),undefined);
  }
  const partial=archive(e);
  partial.eventRules.direct.pop();
  partial.eventCoverage=countEvents(plan,p,partial);
  assert.equal(checkedEvents(partial,d).totals.handlers,2);
  assert.equal(checkedEvents(partial,d).totals.complete,1);
  assert.match(eventCoverageLines(partial,d).join("\n"),/Ready \+ Collect/);
  assert.equal(countEvents(plan,p,{}).totals.complete,0);
  const duplicate=archive(e);
  duplicate.eventRules.direct.push(duplicate.eventRules.direct[0]);
  assert.throws(()=>countEvents(plan,p,duplicate),/duplicate/);
  const short=structuredClone(plan);
  short.handlers=short.handlers.filter(h=>h.event!=="Collect");
  assert.throws(()=>countEvents(short,p,e),/missing/);
  const changed=structuredClone(p.machine.source);
  changed.states.Ready.on.Collect+=1;
  assert.throws(()=>countEvents(plan,{...p,machine:{...p.machine,source:changed}},e),/mismatch/);
});

test("the two request sites count once and their conditional alarm counts separately",async()=>{
  const {e,d}=await review(dispatch);
  const r=checkedEvents(e,d);
  assert.equal(r.totals.handlers,4);
  assert.equal(r.totals.alarms,1);
  assert.equal(r.totals.complete,4);
  assert.deepEqual(r.rows.find(x=>x.event==="Revise").requests,[2]);
  assert.equal(r.rows.find(x=>x.event==="Select").exits,2);
  e.eventMultiple.rows[0].claim.cells[0].requests.reverse();
  assert.equal(checkedEvents(e,d),undefined);
});

test("the ninth straight decision cannot disappear when the search limit is eight",async t=>{
  const events=Array.from({length:9},(_,i)=>"Arrive"+i);
  const {file,dir}=temp(t,[
    "module Desk","version 1","event { "+events.join(" ")+" }",
    "states v1 { Open terminal Closed }",
    "machine Desk { init() => enter Open state Open {",
    ...events.map(k=>"on "+k+" => enter Closed"),"} }",
  ].join("\n"));
  const out=join(dir,"review");
  const summary=execFileSync(bin,["review",file,"--out",out],{encoding:"utf8"});
  const e=JSON.parse(readFileSync(join(out,"report.json"))).evidence;
  const r=checkedEvents(e,e.currentInduction.digest);
  assert.equal(r.totals.handlers,9);
  assert.equal(r.totals.proved,8);
  assert.equal(r.rows.filter(x=>x.status==="open").length,1);
  assert.match(summary,/9 with 9 exits\. 8 proved rules/);
  assert.match(summary,/Open \+ Arrive8 .*Handler budget reached/);
});

test("a checked rule can lack any committed example",async t=>{
  const {file}=temp(t,readFileSync(pickup,"utf8").replace("enter Expected","enter Collected(\"initial\")"));
  const {e,d}=await review(file);
  const r=checkedEvents(e,d);
  assert.equal(r.totals.proved,2);
  assert.equal(r.totals.resolved,2);
  assert.equal(r.totals.replayed,0);
  assert.equal(r.totals.complete,0);
  assert.match(eventCoverageLines(e,d).join("\n"),/0 of 1 requested examples/);
});
