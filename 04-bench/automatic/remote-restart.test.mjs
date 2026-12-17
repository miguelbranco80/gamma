import assert from "node:assert/strict";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const recall=sources["8db1"], crash="Crew.dispatch::UncertainCrash";
async function inspect(t,text) {
  const {file}=fixture(t,text);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file)));
  assert.equal(report.status,"analyzed",report.error);
  return {report,rows:checkedRemoteRules(report,report.digest)};
}

test("the write is already dispatched when both callers arrive, before a different worker recovers it",async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  const claimed=[];
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    if (event.eventId?.startsWith("early-") &&
        this.db.prepare("SELECT 1 FROM outbox WHERE kind='Crew.dispatch' AND status='Dispatched'").get())
      claimed.push(event.kind);
    return dispatch.call(this,m,id,event,...args);
  });
  const {rows}=await inspect(t,recall);
  assert.equal(rows.length,6);
  const row=rows.find(r=>r.event===crash), [e]=row.examples;
  assert.deepEqual(claimed,row.buffered.flatMap(t=>t.batch.before.map(x=>x.kind)));
  assert.deepEqual(row.buffered.map(t=>t.batch.before.map(x=>x.kind).join("/")),
    ["Move/Move","Move/Notice","Notice/Move","Notice/Notice"]);
  for (const {batch,state,views,outbox,recovery} of row.buffered) {
    const order=e.source.payload.order;
    const yard=batch.before.findLast(x=>x.kind==="Move")?.payload.yard??order.yard;
    assert.deepEqual(batch.order[0].next,{tag:"Checking",value:order});
    assert.deepEqual(batch.inbox,batch.before.filter(x=>x.kind==="Notice"));
    assert.deepEqual(state,{tag:"Checking",value:{notice:order.notice,yard}});
    assert.deepEqual(views,{v1:"Checking "+yard});
    assert.deepEqual(outbox.map(x=>[x.status,x.claimGen]),[["Settled",1],["Pending",0]]);
    assert.deepEqual(outbox[1].payload,{serial:e.context.serial,notice:order.notice});
    assert.deepEqual(recovery.reboots,e.reboots);
    assert.deepEqual(recovery.calls.map(x=>[x.kind,x.attemptId,x.boot]),[["Crew.dispatch",1,1],["Crew.find",2,2]]);
    assert.deepEqual(recovery.after,[outbox[0],{...outbox[1],status:"Dispatched",claimGen:1}]);
  }
  for (const change of [
    t=>delete t.recovery, t=>t.recovery.calls.reverse(), t=>t.recovery.reboots[0].boot++,
    t=>t.recovery.after[1].claimGen++, t=>t.outbox[1].claimGen++, t=>t.recovery.after[1].payload.notice++,
  ]) {
    const copy=structuredClone(row);
    change(copy.buffered[0]);
    assert.throws(()=>checkBuffered(copy));
  }
});

const cache=`module Cache
version 1
event { Evict { age: Nat } }
external Disk {
  send store(key: String, timeout: Duration) -> Written | TimedOut | UncertainCrash
  send readonly probe(key: String, timeout: Duration) -> Found | TimedOut
}
states v1 { Flushing Probing terminal Done terminal Gone }
machine Cache(key: String) uses Disk {
  init() => { send Disk.store(key, timeout: 5s) enter Flushing }
  state Flushing {
    defer Evict
    on Disk.store::Written => enter Done
    on Disk.store::TimedOut => enter Gone
    on Disk.store::UncertainCrash => {
      send Disk.probe(key, timeout: 2s)
      enter Probing
    }
  }
  state Probing after 3s => Stop {
    on Evict(e) => if e.age > 50 { enter Gone } else { stay Probing }
    on Disk.probe::Found => enter Done
    on Disk.probe::TimedOut => enter Gone
    on Stop => enter Gone
  }
}
contract {
  enforce own on Disk.probe(sent) => sent == key
}
`;

test("a caller can cancel work and the timer before the recovery pump starts the next read",async t=>{
  const {rows}=await inspect(t,cache);
  const row=rows.find(r=>r.event==="Disk.store::UncertainCrash");
  assert.equal(row.commit.status,"proved",row.commit.reason);
  const [keep,drop]=row.buffered;
  assert.equal(keep.outbox[1].status,"Pending");
  assert.equal(keep.recovery.after[1].status,"Dispatched");
  assert.equal(keep.timers[0].name,"Stop");
  assert.equal(drop.outbox[1].status,"Cancelled");
  assert.deepEqual(drop.recovery.after,drop.outbox);
  assert.deepEqual(drop.recovery.calls.map(c=>c.kind),["Disk.store"]);
  assert.equal(drop.batch.alarms[0].status,"Cancelled");
});

test("a sibling needs a different recovery schedule and receives no FIFO credit",async t=>{
  const two=cache.replace("send Disk.store(key, timeout: 5s)",x=>x+" "+x);
  const {report,rows}=await inspect(t,two);
  const event="Disk.store::UncertainCrash";
  const missing=report.rows.find(r=>r.event===event);
  assert.equal(missing.status,"open");
  assert.match(missing.reason,/Complex handoff/);
  assert.ok(!rows.some(r=>r.event===event));
});

for (const damage of ["drop notice","change before claim","change after claim"])
  test("restart divergence withdraws the account · "+damage,async t=>{
    const {file}=fixture(t,recall);
    const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent, claim=proto.claimPendingOutbox;
    let changed=0,restore;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
      const buffered=event.kind===crash && this.db.prepare("SELECT 1 FROM deferred_inbox").get();
      const result=dispatch.call(this,m,id,event,...args);
      if (!buffered) return result;
      if (damage==="drop notice") changed+=this.db.prepare("DELETE FROM deferred_inbox").run().changes;
      if (damage==="change before claim") {
        changed+=this.db.prepare("UPDATE outbox SET timeout_ms=1 WHERE status='Pending'").run().changes;
        restore=true;
      }
      if (damage==="change after claim") restore=false;
      return result;
    });
    t.mock.method(proto,"claimPendingOutbox",function(...args) {
      // Repair the first fault at claim time. Looking only after the
      // pump would miss what the transaction actually committed.
      if (restore===true) this.db.prepare("UPDATE outbox SET timeout_ms=5000 WHERE status='Pending'").run();
      const group=claim.apply(this,args);
      if (restore===false) changed+=this.db.prepare("UPDATE outbox SET timeout_ms=1 WHERE status='Dispatched'").run().changes;
      restore=undefined;
      return group;
    });
    const report=await remoteRules(gamma,file);
    assert.ok(changed);
    assert.equal(report.status,"disagreement",report.error);
    assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
  });
