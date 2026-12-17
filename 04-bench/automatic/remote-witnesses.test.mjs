import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {readResults} from "../../compiler/bin/model/read-results.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {standaloneReply} from "../../compiler/bin/model/remote-admission.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies,coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), digest=p.info.digest;
  const plan=inductionPlan(gamma,file,digest);
  const rules=JSON.parse(JSON.stringify(await remoteRules(gamma,file,digest,dir)));
  assert.equal(rules.status,"analyzed",rules.error);
  const rows=checkedRemoteRules(rules,digest);
  const reads=await readSafety(gamma,file,digest);
  const count=(source=plan,remote=rules)=>countReplies(source,p,{remoteRules:remote,readSafety:reads});
  return {file,dir,p,plan,rules,rows,reads,count};
}

const both=readFileSync(new URL("../auto-holdout/dispatch/dispatch.gamma",import.meta.url),"utf8")
  .replace("None => hill","None => None").replace("None => pier","None => None");

test("both pending offers must settle before a timed booking and its own matching reply",async t=>{
  const {dir,rules,rows,count}=await inspect(t,both);
  const result=count();
  assert.deepEqual([result.totals.rows,result.totals.composed,result.totals.open],[11,3,0]);
  assert.equal(rows.length,11);
  assert.ok(rules.explored.saved.assignments>0 && rules.explored.decisions<rules.bounds.decisions);
  const bookings=rows.filter(r=>r.state==="Booking");
  assert.equal(bookings.length,5);
  for (const row of bookings) {
    const reserved=row.event==="Press.book::Reserved";
    rerunProof(row,dir,reserved?["sat","sat","unsat"]:["sat","unsat"]);
    for (const e of row.examples) {
      const [start,...steps]=e.inputs, reply=steps.pop(), alarm=steps.pop();
      assert.deepEqual(steps.map(i=>i.event.attemptId).sort(),[1,2]);
      assert.equal(alarm.event.kind,"Select");
      assert.equal(alarm.atMs,start.atMs+10000);
      const [a,b]=steps.toSorted((x,y)=>x.event.attemptId-y.event.attemptId).map(({event,atMs},i)=>{
        assert.equal(event.kind,"Press.quote."+(i?"hill":"pier")+"::Offered");
        assert.ok(atMs<alarm.atMs);
        const q=event.payload;
        assert.deepEqual(q.run,start.init.run);
        assert.equal(q.press,i?"Hill":"Pier");
        assert.ok(q.ticket && q.cents<=start.init.budget && q.ready<=start.init.due &&
          Math.min(q.ready,q.expires)>alarm.atMs);
        return q;
      });
      const winner=b.cents<a.cents || b.cents===a.cents && b.ready<a.ready ? b : a;
      assert.deepEqual(e.source.payload,{order:start.init.order,quote:winner});
      assert.equal(e.source.safeUntilMs,Math.min(winner.ready,winner.expires));
      assert.equal(reply.event.attemptId,3);
      assert.equal(reply.event.kind,row.event);
      const r=reply.event.payload;
      const match=reserved && r.order===start.init.order && r.press===winner.press && r.ticket===winner.ticket;
      const gone=["Press.book::Gone","Press.book::Expired"].includes(row.event);
      assert.equal(e.state.tag,gone?"NoOffer":match?"Reserved":"CheckWithPress");
      assert.equal(e.views.v1,gone?"Unavailable":(match?"Reserved ":"Check ")+winner.press+" / "+winner.ticket);
    }
  }
  const changed=structuredClone(rules);
  changed.rows.find(r=>r.event==="Press.book::Reserved").examples[0].inputs.splice(1,1);
  assert.equal(count(undefined,changed).totals.open,3);
});

const joint=`module Beacon
version 1
type Pair { level: Nat, code: String }
external Gate {
  send readonly unlock(text: String, timeout: Duration) -> Answer(String) | TimedOut
}
event { SetLevel { n: Nat } SetCode { s: String } Touch }
states v1 { Setting(Pair) Checking terminal Seen(String) terminal Failed }
machine Beacon uses Gate {
  init() => enter Setting(Pair { level: 0, code: "" })
  state Setting(pair) after 7s => Open {
    on Touch => stay Setting(pair)
    on SetLevel(x) => stay Setting(pair with { level: x.n })
    on SetCode(x) => stay Setting(pair with { code: x.s })
    on Open => if pair.level == 712081 && pair.code == "midnight" {
      send Gate.unlock(pair.code, timeout: 2s)
      enter Checking
    } else { enter Failed }
  }
  state Checking {
    ignore Touch, SetLevel, SetCode
    on Gate.unlock::Answer(reply) => enter Seen(reply)
    on Gate.unlock::TimedOut => enter Failed
  }
}
view v1 -> String {
  Setting | Checking => "Looking"
  Seen(s) => "Reply " + s
  Failed => "Unavailable"
}`;

test("an unconditional reply can depend on a much earlier guard over two caller updates",async t=>{
  const {rows,count,rules}=await inspect(t,joint);
  assert.ok(rules.explored.saved.assignments>0);
  assert.equal(count().totals.open,0);
  assert.equal(rows.length,2);
  for (const row of rows) {
    const [e]=row.examples;
    const calls=Object.fromEntries(e.inputs.slice(1,-2).map(({event})=>[event.kind,event.payload]));
    assert.deepEqual(calls,{SetCode:{s:"midnight"},SetLevel:{n:712081}});
    assert.equal(e.schedule.handoffAtMs,7000);
    assert.deepEqual(e.source.payload,{text:"midnight"});
  }
  // Resetting the other value makes every real issuance impossible.
  // The graph still contains the edge. A failed search cannot remove it.
  const blocked=joint.replace("level: x.n","level: x.n, code: \"\"")
    .replace("code: x.s","code: x.s, level: 0");
  const result=await inspect(t,blocked);
  assert.equal(result.rows.length,0);
  const open=result.count().answers.find(a=>a.method==="open");
  assert.equal(open.status,undefined);
  assert.match(open.reason,/no complete assignment/);
});

test("the issuer can stay without updating any of the fields needed by the reply",async t=>{
  const staying=joint.replace("Setting(Pair) Checking","Setting(Pair)").replace("enter Checking","stay Setting(pair)")
    .replace("  }\n  state Checking {\n    ignore Touch, SetLevel, SetCode\n","").replace("Setting | Checking","Setting");
  const {rows,count}=await inspect(t,staying);
  assert.equal(count().totals.open,0);
  assert.equal(rows.length,2);
  for (const row of rows) {
    const [e]=row.examples;
    assert.deepEqual(e.prior,{tag:"Setting",value:{level:712081,code:"midnight"}});
    assert.equal(e.inputs.at(-2).event.kind,"Open");
    assert.equal(e.source.status,"Settled");
  }
});

test("a change to the newly reached request in SQLite invalidates its proof",async t=>{
  const {file}=fixture(t,joint);
  const proto=SqliteGammaStore.prototype, write=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result=write.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE kind='Gate.unlock'").run().changes;
    return result;
  });
  const r=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(r.status,"disagreement",r.error);
  assert.deepEqual(checkedRemoteRules(r,r.digest),[]);
});

const orphan=`module Lab
version 1
external Sensor {
  send readonly open(timeout: Duration) -> Ready | TimedOut
  send readonly read(timeout: Duration) -> Sample(String) | Fault | TimedOut
}
event { Start }
states v1 { Waiting Settling Checking terminal Seen(String) terminal Failed }
machine Panel uses Sensor {
  init() => { send Sensor.open(timeout: 3s) enter Waiting }
  state Waiting {
    ignore Start
    ignore Sensor.open::Ready
    on Sensor.open::TimedOut => enter Failed
  }
  state Settling after 1s => Check {
    ignore Start
    on Check => { send Sensor.read(timeout: 3s) enter Checking }
  }
  state Checking {
    ignore Start
    on Sensor.read::Sample(s) => enter Seen(s)
    ignore Sensor.read::Fault
    on Sensor.read::TimedOut => enter Failed
  }
}
view v1 -> String {
  Waiting | Checking | Settling => "Measuring"
  Seen(s) => "Value " + s
  Failed => "Unavailable"
}`;

test("ignored and disconnected replies stay in the denominator, even when both apply",async t=>{
  const {file,p,plan,rows,reads,count}=await inspect(t,orphan);
  const r=count(), open=r.answers.filter(a=>a.method==="open");
  assert.deepEqual([r.totals.rows,r.totals.open,r.totals.complete],[5,3,0]);
  assert.equal(readResults(reads,r,r.digest).replies.answers,2);
  assert.deepEqual(open.map(a=>[a.event,a.status]).sort(),[
    ["Sensor.open::Ready","ignored"],["Sensor.read::Fault","ignored"],["Sensor.read::Sample","disconnected"]
  ]);
  const text=coverageLines(r,r.digest).join("\n");
  assert.match(text,/Ready .*ignored reply\./);
  assert.match(text,/Sample .*no path from init on fresh instances/);
  assert.match(text,/Fault .*ignored reply, no path from init/);
  assert.deepEqual(rows.map(r=>r.event),["Sensor.open::TimedOut"]);
  // Disposition of a delivery and disposition of a workflow are
  // separate questions. An ignored reply can retire a live attempt.
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"lab",nowMs:()=>32});
  try {
    const m=p.machine;
    db.createInstance(m,"lab",{});
    const [{attemptId,claimGen}]=db.claimPendingOutbox("lab",32,m.protocol.command);
    db.dispatchEvent(m,"lab",{kind:"Sensor.open::Ready",attemptId,claimGen});
    const saved=db.getState("lab").state;
    assert.deepEqual(saved,{tag:"Waiting"});
    assert.equal(p.views.v1(saved),"Measuring");
    assert.deepEqual(db.db.prepare("SELECT status FROM outbox").all().map(r=>r.status),["Settled"]);
    assert.equal(db.claimPendingOutbox("lab",32,m.protocol.command).length,0);
  } finally {db.close();}
  assert.equal(plan.timers.length,1);
  assert.deepEqual(plan.entryTimers,[]);
  const eventPlan=inductionPlan(gamma,file,p.info.digest,{events:true});
  const h=eventPlan.handlers.find(h=>h.event==="Sensor.open::TimedOut");
  for (const mutate of [x=>x.timers.pop(),x=>x.entryTimers.push(x.timers[0]),x=>x.timers[0].event="Other"]) {
    const copy=structuredClone(eventPlan);
    mutate(copy);
    assert.throws(()=>standaloneReply(copy,p,h),/Different timer inventory/);
  }
  for (const mutate of [x=>x.handlers.shift(),x=>x.callers.pop(),x=>x.timers.pop()]) {
    const copy=structuredClone(plan);
    mutate(copy);
    assert.throws(()=>count(copy),/inventory/);
  }
  const partial=count({...plan,gaps:["missing source data"]});
  assert.equal(partial.answers.some(a=>a.status==="disconnected"),false);
  open[0].status="proved";
  assert.deepEqual(coverageLines(r,r.digest),[]);
});

test("a caller route connects a previously isolated timer and reply without changing ignore",async t=>{
  const connected=orphan.replace("event { Start }","event { Start { enabled: Bool } }")
    .replace("ignore Start","on Start(x) => if x.enabled { enter Settling } else { stay Waiting }");
  const {count,rows,plan}=await inspect(t,connected);
  const r=count();
  assert.equal(r.totals.open,2);
  assert.ok(r.answers.filter(a=>a.method==="open").every(a=>a.status==="ignored" && a.reason==="ignored reply"));
  const sample=rows.find(r=>r.event==="Sensor.read::Sample").examples[0];
  assert.deepEqual(sample.inputs.slice(1).map(i=>i.event.kind),["Start","Check","Sensor.read::Sample"]);
  assert.equal(sample.views.v1,"Value "+sample.state.value);
  const changed=structuredClone(plan);
  changed.handlers=changed.handlers.filter(h=>h.event!=="Start");
  assert.throws(()=>count(changed),/inventory/);
  const lost=structuredClone(plan), start=lost.handlers.find(h=>h.event==="Start");
  start.routes=start.routes.filter(r=>r.to!=="Settling");
  assert.equal(start.routes.length,1);
  assert.throws(()=>count(lost),/changed transition inventory/);
});
