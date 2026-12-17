import assert from "node:assert/strict";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {fixture,gamma} from "./choice-cases.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkOptions} from "../../compiler/bin/model/event-options.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventCoverage,eventCoverageLines} from "../../compiler/bin/model/event-coverage.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {eventJobs,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";

const packing=`module Containers
version 1
type Label { key: Int, hidden: List<Int> }
external Depot { send receive(box: Label, timeout: Duration) -> Done | TimedOut | UncertainCrash }
event { Pack { send_it: Bool, replacement: List<Int> } }
states v1 { Open(Label) Sent terminal Closed }
machine PackBox uses Depot {
  init(label: Label) => enter Open(label)
  state Open(label) {
    on Pack(p) => {
      if p.send_it {
        send Depot.receive(label with { hidden: p.replacement }, timeout: 2s)
        enter Sent
      } else { stay Open(label) }
    }
  }
  state Sent {
    ignore Pack
    on Depot.receive::{Done | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const deep=packing.replace("type Label",`type A { next: B }
type B { next: C }
type C { next: D }
type D { counter: Int }
type Label`)
  .replace("hidden: List<Int>","hidden: A").replace(", replacement: List<Int>","")
  .replace("p.replacement","A { next: B { next: C { next: D { counter: 333 } } } }");
const empty=packing.replace("type Label","type Empty {}\ntype Label")
  .replace("hidden: List<Int>","hidden: Empty").replace(", replacement: List<Int>","")
  .replace("p.replacement","Empty {}");
const nest=counter=>({next:{next:{next:{counter}}}});

test("an omitted wire field stays unresolved even when every visible assignment is proved",async t=>{
  for (const [source,path,before,after] of [
    [packing,"hidden",[2],[7,8]],
    [empty,"hidden",{},{}],
    [deep,"hidden.next.next.next.counter",nest(5),nest(333)]
  ]) {
    const {file}=fixture(t,source);
    const plan=inductionPlan(gamma,file);
    const result=await eventRules(gamma,file,plan.digest);
    const [row]=result.rows;
    assert.equal(row.status,"proved",row.reason);
    assert.equal(row.complete,true);
    const {cells}=row.claim, send=cells.find(c=>c.queue), stay=cells.find(c=>!c.queue);
    assert.deepEqual(send.values.find(v=>v.field==="sent.box.key").value,{key:"saved.key"});
    assert.deepEqual(send.unknown,["sent.box."+path]);
    const e={eventRules:result};
    e.eventCoverage=await eventCoverage(gamma,file,plan.digest,e);
    assert.equal(e.eventCoverage.totals.proved,1);
    assert.equal(e.eventCoverage.totals.replayed,1);
    assert.equal(e.eventCoverage.totals.resolved,0);
    assert.equal(e.eventCoverage.totals.complete,0);
    assert.ok(eventCoverageLines(e,plan.digest).some(l=>l.includes("sent.box."+path)));
    assert.deepEqual(stay.unknown,["saved."+path]);
    assert.ok(eventRuleLines(result,plan.digest).some(s=>s.includes("sent.box."+path)));
    const [h]=eventJobs(plan), p=await enforcedProgram(gamma,file);
    const omitted=checkOptions(plan,p,h);
    proveCases(plan,h,cells,omitted);
    const missing=structuredClone(cells);
    missing.find(c=>c.queue).unknown=[];
    assert.throws(()=>proveCases(plan,h,missing,omitted),/Missing or mistyped assignment/);
    const {bindings:{packBoxMachine:m}}=await compile(gamma,file);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>100});
    try {
      const runner=createRunner(m,db,{execSend:assert.fail});
      runner.create("a",{label:{key:5,hidden:before}});
      runner.dispatch("a",{kind:"Pack",payload:{sendIt:true,...source===packing && {replacement:after}}});
      const body=JSON.parse(db.db.prepare("SELECT payload_json FROM outbox").get().payload_json);
      assert.deepEqual(body,{box:{key:5,hidden:after}});
    } finally { db.close(); }
  }
});
