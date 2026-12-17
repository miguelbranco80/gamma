import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {siblingContrastLines} from "../../compiler/bin/model/sibling-contrast.mjs";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedSiblingContrasts,siblingContrast} from "../../compiler/bin/model/sibling-contrast.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

// An optional note is intentionally immaterial to this decision.
const gallery=`
module Gallery
version 1
event { Notify { exhibit: String, memo: String } }
states v1 { Open terminal Arrived }
machine Gallery(work: String) {
  init() => enter Open
  state Open {
    on Notify(note) => {
      if note.exhibit == work { enter Arrived }
      else { stay Open }
    }
  }
}
`;
const shipment=`
module Shipment
version 1
type Item { code: String, carrier_name: String }
event { Prepare { tag: String } Check { item: Item } }
external Depot {
  send ship(tag: String, timeout: Duration) -> Loaded | TimedOut | UncertainCrash
}
states v1 { Idle Ready(String) Sending terminal Done }
machine Shipment uses Depot {
  init() => enter Idle
  state Idle {
    ignore Check
    on Prepare(p) => enter Ready(p.tag)
  }
  state Ready(label) {
    ignore Prepare
    on Check(reading) => {
      if reading.item.code != label { stay Ready(label) }
      else {
        send Depot.ship(label, timeout: 2s)
        enter Sending
      }
    }
  }
  state Sending {
    ignore Check
    ignore Prepare
    on Depot.ship::{Loaded | TimedOut | UncertainCrash} => enter Done
  }
}
`;

async function inspect(t,source=gallery) {
  const {file}=fixture(t,source);
  const currentInduction=sourceFacts(gamma,file),{digest}=currentInduction;
  assert.equal(currentInduction.status,"proved",currentInduction.error);
  const evidence={currentInduction,eventRules:await eventRules(gamma,file,digest)};
  assert.equal(evidence.eventRules.status,"analyzed",evidence.eventRules.error);
  const run=()=>siblingContrast(gamma,file,digest,evidence);
  const report=JSON.parse(JSON.stringify(await run()??null));
  const rows=checkedSiblingContrasts(report,digest);
  return {file,digest,evidence,run,report,rows};
}

test("intentional metadata gives an example with a separate one-field control",async t=>{
  const {rows,report}=await inspect(t);
  assert.equal(report?.status,"sampled",report?.error);
  assert.equal(report.explored.stores,3);
  assert.equal(rows.length,1);
  const [{base,varied,control,field,peer}]=rows;
  assert.deepEqual([field,peer],["input.memo","input.exhibit"]);
  assert.deepEqual([base,varied,control].map(r=>r.state.tag),["Arrived","Arrived","Open"]);
  const [a,b,c]=[base,varied,control].map(r=>r.inputs.at(-1).event.payload);
  assert.notEqual(a.memo,b.memo);
  assert.equal(a.exhibit,b.exhibit);
  assert.equal(a.memo,c.memo);
  assert.notEqual(a.exhibit,c.exhibit);
});

test("nested fields from a later caller can leave the actual handoff unchanged",async t=>{
  const {rows,report}=await inspect(t,shipment);
  assert.equal(report?.status,"sampled",report?.error);
  const [{base,varied,control,field,peer}]=rows;
  assert.deepEqual([field,peer],["input.item.carrier_name","input.item.code"]);
  assert.deepEqual([base,varied,control].map(r=>r.state.tag),["Sending","Sending","Ready"]);
  assert.deepEqual(base.inputs.slice(0,-1),varied.inputs.slice(0,-1));
  assert.deepEqual(base.calls,varied.calls);
  assert.deepEqual(base.calls.map(c=>c.kind),["Depot.ship"]);
  assert.deepEqual(control.calls,[]);
});

for (const [name,source] of [
  ["both fields checked",gallery.replace(" == work"," == work && note.memo == work")],
  ["different types",gallery.replace("memo: String","memo: Nat")],
  ["different parent records",gallery.replace("event {","type More { memo: String }\nevent {")
    .replace("exhibit: String, memo: String","exhibit: String, extra: More")]
]) test(name+" supplies no comparison",async t=>{
  const {report,rows}=await inspect(t,source);
  assert.deepEqual(rows,[]);
  assert.equal(report,null);
});

test("a field copied to the saved record cannot support the omission example",async t=>{
  const source=gallery.replace("terminal Arrived","terminal Arrived(String)").replace("enter Arrived","enter Arrived(note.memo)");
  const {rows}=await inspect(t,source);
  assert.deepEqual(rows,[]);
});

test("an invalid alternate value cannot supply a history",async t=>{
  const source=gallery.replace("event {",'type Note = String where self == ""\nevent {').replace("memo: String","memo: Note");
  const {report,rows}=await inspect(t,source);
  assert.equal(report?.status,"open",report?.error);
  assert.deepEqual(rows,[]);
});

test("changing a second field or the input identifier invalidates the comparison",async t=>{
  const {rows,report,digest,file,run}=await inspect(t);
  assert.equal(rows.length,1);
  assert.deepEqual(checkedSiblingContrasts(report,"different"),[]);
  for (const edit of [e=>e.eventId+="2",e=>e.payload.exhibit+="!"]) {
    const {evidence,...changed}=structuredClone(report);
    edit(changed.rows[0].varied.inputs.at(-1).event);
    assert.deepEqual(checkedSiblingContrasts({...changed,evidence:hash(JSON.stringify(changed))},digest),[]);
  }
  writeFileSync(file,gallery.replace("memo: String","extra: String"));
  assert.equal((await run()).status,"unverified");
});

test("a host that substitutes a note invalidates the run even if the state still matches",async t=>{
  const {run,digest,rows}=await inspect(t);
  assert.equal(rows.length,1);
  const proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
  let hit=false;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event){
    if (event.kind==="Notify") {
      hit=true;
      event={...event,payload:{...event.payload,memo:event.payload.memo+"!"}};
    }
    return dispatch.call(this,machine,id,event);
  });
  const report=await run();
  assert.ok(hit);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedSiblingContrasts(report,digest),[]);
});

test("a missing worker handoff invalidates the write example",async t=>{
  const {run,digest,rows}=await inspect(t,shipment);
  assert.equal(rows.length,1);
  const blocked=t.mock.method(SqliteGammaStore.prototype,"checkHandoff",()=>false);
  const report=await run();
  assert.ok(blocked.mock.callCount());
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedSiblingContrasts(report,digest),[]);
});

test("ordinary review prints only a replayed sibling example with its control",t=>{
  const {file}=fixture(t,gallery), out=file+".audit";
  const full=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  const r=JSON.parse(readFileSync(out+"/report.json"));
  assert.equal(r.status,"analyzed");
  const {siblingContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=siblingContrastLines(report,digest);
  const view=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert.match(line,/Notify.memo.*same Arrived.*Notify.exhibit.*Open/);
  assert.doesNotMatch(line,/wrong|should|always|mistake|never/);
  assert(view().includes(line));
  assert(full.includes(line));
  report.rows[0].control.state.tag="Arrived";
  assert(!view().includes(line));
});
