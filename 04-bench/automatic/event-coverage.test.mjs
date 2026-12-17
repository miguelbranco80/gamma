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

test("each excluded exit has an independent unsatisfiable query on the original guard",async t=>{
  const text=`module Scale
version 1
event { Enter { amount: Int } }
states v1 { Open terminal Paid terminal Review }
machine Scale() {
  init() => enter Open
  state Open {
    on Enter(e) => if e.amount / 2 * 2 == 1 {
      enter Review
    } else {
      enter Paid
    }
  }
}`;
  const {file,dir}=temp(t,text);
  const {d,plan,p}=await review(file);
  const event=await eventRules(bin,file,d,dir,{direct:true});
  const [rule]=event.rows;
  assert.deepEqual(rule.claim.excluded,[{index:0,line:9}]);
  assert.deepEqual(rule.claim.cells.map(c=>c.index),[1]);
  const script=join(dir,rule.proof.file);
  const actual=execFileSync("z3",[script],{encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(actual,["sat","unsat","unsat"]);
  assert.deepEqual(actual,rule.proof.expected);
  const e={eventRules:event};
  e.eventCoverage=countEvents(plan,p,e);
  const r=checkedEvents(archive(e),d);
  assert.equal(r.totals.exits,2);
  assert.equal(r.totals.examples,1);
  assert.match(eventCoverageLines(e,d).join("\n"),/exit 1 L9 excluded/);
  const changed=structuredClone(plan);
  changed.handlers.find(h=>h.event==="Enter").routes[0].line++;
  assert.throws(()=>countEvents(changed,p,e),/mismatch/);
  rule.claim.excluded.pop();
  assert.equal(checkedEvents(e,d),undefined);
  assert.equal(countEvents(plan,p,e).totals.proved,0);
  writeFileSync(file,text.replace("== 1","== 2"));
  const live=await review(file);
  assert.equal(live.e.eventCoverage.rows[0].excluded,undefined);
  assert.equal(live.e.eventRules.rows[0].claim.cells.length,2);
});

test("count a deferred alarm handler in its receiving state without giving it another due date",async t=>{
  const {file}=temp(t,`module Batch
version 1
event { Add Publish }
states v1 { Waiting Held terminal Done(String) }
machine Batch() {
  init() => enter Waiting
  state Waiting after 0ms => Alarm {
    defer Add, Alarm
    on Publish => enter Held
  }
  state Held {
    on Add => enter Done("add")
    on Alarm => enter Done("alarm")
    ignore Publish
  }
}`);
  const {e,d,plan,p}=await review(file);
  const r=checkedEvents(e,d);
  assert.equal(r.totals.handlers,3);
  assert.equal(r.totals.alarms,1);
  const a=r.rows.find(x=>x.timer);
  assert.deepEqual([a.state,a.event,a.outside,a.delayMs],["Held","Alarm",true,undefined]);
  assert.equal(a.status,"complete");
  assert.equal(r.totals.complete,3);
  assert.deepEqual(a.deferredFrom,[{state:"Waiting",delayMs:0}]);
  const alarm=e.eventRules.direct.find(x=>x.event==="Alarm");
  const [example]=alarm.examples;
  assert.deepEqual(example.batch.before,[{kind:"Alarm",timerId:1,payload:{at:0}}]);
  assert.equal(example.batch.order[example.decision].phase,"Replay");
  assert.deepEqual(example.state,{tag:"Done",value:"alarm"});
  const wrong=structuredClone(plan);
  wrong.timers[0].delayMs=1;
  assert.throws(()=>countEvents(wrong,p,e),/mismatch/);
  const changed=structuredClone(plan);
  changed.timers=[];
  assert.throws(()=>countEvents(changed,p,e),/mismatch/);
});
