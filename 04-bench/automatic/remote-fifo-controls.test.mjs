import assert from "node:assert/strict";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=`module Parcel
version 1
event { Confirm(String) }
external Depot {
  send readonly inspect(order: String, timeout: Duration) -> Ready(String) | TimedOut
  send readonly quote(code: String, timeout: Duration) -> Priced | TimedOut
  emit confirm(who: String)
}
states v1 { Pending Review(String) terminal Closed(String) terminal Gone }
machine Parcel(order: String) uses Depot {
  init() => { send Depot.inspect(order, timeout: 2s) enter Pending }
  state Pending {
    defer Confirm
    on Depot.inspect::Ready(code) => {
      send Depot.quote(code, timeout: 3s)
      enter Review(code)
    }
    on Depot.inspect::TimedOut => enter Gone
  }
  state Review(result) after 1h => End {
    on Confirm(who) => { emit Depot.confirm(who) enter Closed(who) }
    on Depot.quote::{Priced | TimedOut} => enter Gone
    on End => enter Gone
  }
}
contract {
  enforce own on Depot.inspect::Ready(id, code) => id == order
  enforce accepted on Depot.confirm(who) => who != ""
}`;
const ready="Depot.inspect::Ready";

async function inspect(t,text) {
  const {file}=fixture(t,text), report=await remoteRules(gamma,file);
  assert.equal(report.status,"analyzed",report.error);
  const row=checkedRemoteRules(report,report.digest).find(r=>r.event===ready);
  assert.ok(row,JSON.stringify(report.rows[0]));
  return row;
}

test("the reply queues a quote even when a buffered confirmation cancels it before handoff",async t=>{
  const r=await inspect(t,source), [direct]=r.examples, [trial]=r.buffered;
  const code=direct.inputs.at(-1).event.payload;
  assert.deepEqual(direct.request.payload,{code});
  assert.equal(direct.request.status,"Pending");
  assert.match(remoteBranches(ready,r).join("\n"),/Review → commit Closed · Depot.quote Cancelled · no active timer/);
  assert.deepEqual(trial.batch.order[0].next,{tag:"Review",value:code});
  assert.deepEqual(trial.batch.order.map(x=>x.queued),[[2],[]]);
  assert.deepEqual(trial.state,{tag:"Closed",value:trial.batch.before[0].payload});
  assert.deepEqual(trial.outbox[1],{...direct.request,status:"Cancelled"});
  assert.equal(trial.batch.alarms[0].status,"Cancelled");

  const changed=await inspect(t,source.replace("quote(code,","quote(order,").replace("enter Review(code)",'enter Review("new")'));
  const values=changed.claim.cells[0].values;
  assert.deepEqual(values.find(x=>x.field==="sent.code").value,{key:"start.order"});
  assert.deepEqual(values.find(x=>x.field==="saved").value,{literal:"new"});
  assert.equal(changed.buffered[0].batch.order[0].next.value,"new");
  assert.equal(changed.buffered[0].outbox[1].payload.code,changed.examples[0].context.order);
});

test("a new caller branch needs a separate history that leaves the quote and its timer active",async t=>{
  const changed=source.replace("on Confirm(who) => { emit Depot.confirm(who) enter Closed(who) }",
    'on Confirm(who) => if who == "same" { emit Depot.confirm(who) enter Closed(result) } else { stay Review(result) }');
  const r=await inspect(t,changed), [held,released]=r.buffered;
  assert.deepEqual(held.batch.order.map(s=>s.next.tag),["Review","Review","Review"]);
  assert.deepEqual(held.timers.map(a=>[a.name,a.due]),[["End",3600000]]);
  assert.equal(held.outbox[1].status,"Pending");
  assert.equal(released.state.value,r.examples[0].inputs.at(-1).event.payload);
  assert.equal(released.outbox[1].status,"Cancelled");
});

test("a guard refusing the replay rolls back even the matching reply",async t=>{
  const {file}=fixture(t,source.replace('who != ""',"who != who"));
  const {bindings:{parcelMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>75});
  t.after(()=>db.close());
  db.createInstance(m,"id",{order:"west"});
  const [{attemptId,claimGen}]=db.claimPendingOutbox("id",75,m.protocol.command);
  for (const who of ["Ada","Ben"]) assert.ok(db.dispatchEvent(m,"id",{kind:"Confirm",eventId:who,payload:who}).deferred);
  assert.throws(()=>db.dispatchEvent(m,"id",{kind:ready,payload:"parcel-3",attemptId,claimGen}),ContractError);
  assert.equal(db.getState("id").state.tag,"Pending");
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n,2);
  assert.deepEqual(db.db.prepare("SELECT status FROM outbox").all().map(x=>x.status),["Dispatched"]);
  const report=await remoteRules(gamma,file);
  assert.equal(report.status,"analyzed",report.error);
  assert.match(report.rows[0].reason,/No FIFO witness for Closed/);
  assert.ok(report.rows[0].gaps.includes("ContractError"));
  assert.ok(!checkedRemoteRules(report,report.digest).some(r=>r.event===ready));
});

for (const [damage,sql] of [
  ["wrong owner","UPDATE outbox SET instance_id='other' WHERE status='Cancelled'"],
  ["wrong payload","UPDATE outbox SET payload_json=json_set(payload_json,'$.code','other') WHERE status='Cancelled'"],
  ["lost alarm","DELETE FROM timers WHERE status='Cancelled'"],
  ["lost caller","DELETE FROM deferred_inbox"],
  ["skipped exchange"],["skipped replay validation"],["reversed callers"]
]) test("a buffered commit invalidates all credit after a host mutation · "+damage,async t=>{
  const {file}=fixture(t,source), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    if (event.kind!==ready || !this.db.prepare("SELECT 1 FROM deferred_inbox").get())
      return dispatch.call(this,m,id,event,...args);
    const protocol={...m.protocol};
    if (damage==="skipped exchange") protocol.exchange=()=>{changed++};
    if (damage==="skipped replay validation") protocol.decision=(...args)=>{
      if (args[1].nextState.tag==="Closed") { changed++; return; }
      return m.protocol.decision(...args);
    };
    if (damage==="reversed callers") {
      const [a,b]=this.db.prepare("SELECT * FROM deferred_inbox ORDER BY seq").all();
      const update=this.db.prepare("UPDATE deferred_inbox SET event_json=? WHERE seq=?");
      update.run(a.event_json,b.seq);
      update.run(b.event_json,a.seq);
      changed++;
    }
    const result=dispatch.call(this,{...m,protocol},id,event,...args);
    if (sql) changed+=this.db.prepare(sql).run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed,report.error);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});
