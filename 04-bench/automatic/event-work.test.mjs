import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {programs} from "../exp15-counter/edits.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {eventCoverage} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {lostRequestLine} from "../../compiler/bin/model/event-work-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const original=readFileSync(new URL("../exp15-counter/original.gamma",import.meta.url),"utf8");
const changed=programs(original).find(p=>p.id==="m04").source;

async function run(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-work-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  const {digest}=inductionPlan(bin,file);
  const rules=JSON.parse(JSON.stringify(await eventRules(bin,file,digest,dir,{direct:true})));
  const rows=checkedRules(rules,digest,{direct:true});
  const evidence={eventRules:rules,currentExecutions:{status:"sampled",program:{digest}},currentInduction:{digest}};
  if (rules.status==="analyzed") evidence.eventCoverage=await eventCoverage(bin,file,digest,evidence);
  const render=()=>decisionLines({files:[file],status:"analyzed",evidence}).join("\n");
  return {rules,digest,rows,evidence,render};
}

for (const [id,source,retire] of [["original",original,false],["m04",changed,true]]) {
  test(id+" · changing a pickup name before and after the print room receives the order",async t=>{
    const {rules,rows,digest,evidence,render}=await run(t,source);
    assert.equal(rules.status,"analyzed",rules.error);
    const row=rows.find(x=>x.state==="Printing" && x.event==="Nominate");
    assert.equal(row.examples.length,2);
    const [yes,no]=row.examples;
    assert.deepEqual(yes.inputs.slice(1).map(i=>i.event.kind),["Edit","Confirm","Nominate"]);
    assert.ok(yes.inputs.at(-1).event.payload.name);
    assert.equal(no.inputs.at(-1).event.payload.name,"");
    for (const x of row.examples) {
      const cancelled=x===yes && retire;
      assert.deepEqual(x.work.requests,[{operation:"Room.print",attemptId:1,readonly:false,
        from:"Pending",status:cancelled?"Cancelled":"Pending"}]);
      const held=x.work.held;
      assert.equal(held.attemptId,1);
      assert.equal(held.status,cancelled?"Cancelled":"Dispatched");
      assert.equal(held.ignoredReply?.event.kind,cancelled?"Room.print::Refused":undefined);
      if (cancelled) assert.equal(held.settled,undefined);
      else {
        assert.equal(held.settled.state.tag,"Finished");
        assert.equal(held.settled.input.event.kind,"Room.print::Refused");
        assert.equal(held.settled.views.v1.status,"declined");
        assert.equal(held.settled.views.v1.slip.pickup,x.state.value.pickup);
      }
    }
    assert.equal(rules.explored.handoffs,2);
    const line=lostRequestLine(evidence,digest);
    for (const text of [render(),eventRuleLines(rules,digest).join("\n")]) {
      assert.match(text,/kept Room.print #1 before and after dispatch/);
      if (retire) {
        assert.match(text,/cancelled Room.print #1 before and after dispatch/);
        assert.match(text,/Room.print::Refused reply to #1 had no effect/);
        assert.match(text,/cannot undo a write/);
      } else assert.doesNotMatch(text,/cancelled Room.print/);
    }
    if (retire) assert.match(line,/Nominate in Printing cancelled Room.print without replacing it/);
    else assert.equal(line,undefined);
    assert.equal(lostRequestLine(evidence,digest+"?"),undefined);
    yes.work.held.attemptId=71;
    assert.equal(lostRequestLine(evidence,digest),undefined);
    assert.doesNotMatch(render(),/Room.print #1/);
    assert.doesNotMatch(eventRuleLines(rules,digest).join("\n"),/Room.print #1/);
  });
}

const wake=`module Wake
version 1
event { Reset }
external API { send readonly fetch(timeout: Duration) -> Ok | TimedOut }
states v1 { Waiting terminal Done }
machine Wake() uses API {
  init() => { send API.fetch(timeout: 1s) enter Waiting }
  state Waiting after 30ms => Elapsed {
    on Reset => { send API.fetch(timeout: 1s) enter Waiting }
    on Elapsed => enter Done
    on API.fetch::{Ok | TimedOut} => enter Done
  }
}`;

test("identical deadlines and command arguments refer to different work after re-entry",async t=>{
  const {rows,rules,digest,evidence,render}=await run(t,wake);
  assert.equal(rules.status,"analyzed",rules.error);
  const [x]=rows.find(r=>r.event==="Reset").examples;
  assert.deepEqual(x.work.timers,[{id:1,name:"Elapsed",due:30,status:"Cancelled"}]);
  assert.deepEqual(x.timers,[{name:"Elapsed",due:30}]);
  assert.equal(x.work.held.ignoredReply.event.kind,"API.fetch::Ok");
  assert.equal(x.request.attemptId,2);
  assert.equal(lostRequestLine(evidence,digest),undefined);
  assert.match(render(),/cancelled API.fetch #1, Elapsed timer #1.*Queued API.fetch #2/);
});

test("a stay keeps the old claim and timer",async t=>{
  const {rows,rules}=await run(t,wake.replace(/on Reset => .*\n/,"on Reset => stay Waiting\n"));
  assert.equal(rules.status,"analyzed",rules.error);
  const [x]=rows.find(r=>r.event==="Reset").examples;
  assert.deepEqual(x.work.timers,[{id:1,name:"Elapsed",due:30,status:"Active"}]);
  assert.equal(x.work.held.status,"Dispatched");
  assert.equal(x.request,undefined);
});

test("an effect only on a cancelled reply withdraws the proof",async t=>{
  const proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
  let seen=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const r=dispatch.apply(this,args);
    if (args[2]?.kind==="Room.print::Refused")
      seen+=this.db.prepare("UPDATE outbox SET timeout_ms=99 WHERE status='Cancelled'").run().changes;
    return r;
  });
  const {rules,rows}=await run(t,changed);
  assert.ok(seen);
  assert.equal(rules.status,"disagreement",rules.error);
  assert.match(rules.error,/cancelled request had an effect/);
  assert.deepEqual(rows,[]);
});

test("a cancelled timer presented as fired despite an identical replacement withdraws the rule",async t=>{
  const proto=SqliteGammaStore.prototype,save=proto.persistTransitionInTx;
  let seen=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    save.apply(this,args);
    seen+=this.db.prepare("UPDATE timers SET status='Fired' WHERE status='Cancelled' AND "+
      "EXISTS (SELECT 1 FROM timers WHERE status='Active')").run().changes;
  });
  const {rules,rows}=await run(t,wake);
  assert.ok(seen);
  assert.equal(rules.status,"disagreement",rules.error);
  assert.match(rules.error,/wrong timer generation/);
  assert.deepEqual(rows,[]);
});
