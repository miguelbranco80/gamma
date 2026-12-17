// Reach the state through the actual commits, then send another caller
// input. No saved state, timer ID or pending command is imported.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {callerActions,checkedActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {callerActionLines} from "../../compiler/bin/model/caller-action-text.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=x=>resolve(import.meta.dirname,x+".gamma");
const depot=source("../depot/packet/baseline");
async function prepare(file,replies=false) {
  const plan=inductionPlan(gamma,file), d=plan.digest;
  const rules=await eventRules(gamma,file,d,undefined,{direct:true});
  const tables=replies ? await replyTables(gamma,file,d,plan,undefined,undefined,rules) : undefined;
  return {d,rules,tables,run:(a=rules,b=tables)=>callerActions(gamma,file,d,plan,a,undefined,b)};
}
function inState(report,state) {
  const claim=checkedActions(JSON.parse(JSON.stringify(report)),report.digest);
  assert.ok(claim,report.error);
  const out=new Map();
  for (const sample of report.samples) {
    const row=claim.rows[sample.cell];
    if (row.state!==state) continue;
    assert.equal(row.kind,"ignore");
    assert.equal(sample.result.tag,state);
    assert.equal(sample.inputs.at(-1).event.kind,row.event);
    assert(!out.has(row.event));
    out.set(row.event,sample);
  }
  return out;
}

test("a report stays queued through fresh scanner and feed events after a conditional filing",async t=>{
  const {d,rules,run}=await prepare(depot);
  const base=await run();
  const filing=inState(base,"Filing");
  assert.deepEqual([...filing.keys()].sort(),["Counted","Moved"]);
  for (const s of filing.values()) {
    assert.deepEqual(s.inputs.slice(1,-1).map(i=>i.event.kind),["Counted","Counted"]);
    assert.equal(new Set(s.inputs.slice(1).map(i=>i.event.eventId)).size,3);
    assert.deepEqual(s.attempts,[{attemptId:1,status:"Pending"}]);
    assert.deepEqual(s.writes,["Register.file"]);
    assert.deepEqual(s.views.v1,{instruction:"Filing",ticket:""});
  }
  assert.match(callerActionLines(base,d).join("\n"),/Filing ignores Counted, Moved/);
  const stale=structuredClone(rules);
  stale.digest="different";
  assert.equal(inState(await run(stale),"Filing").size,0);
  const edited=readFileSync(depot,"utf8").replace("ignore Moved",
    "on Moved(m) => { enter Open(Stock { revision: m.revision, expected: m.expected }) }");
  const next=await prepare(fixture(t,edited).file);
  const changed=await next.run();
  assert.deepEqual([...inState(changed,"Filing").keys()],["Counted"]);
  assert.equal(changed.claim.rows.find(r=>r.state==="Filing" && r.event==="Moved").kind,"handler");
});

test("a timer hands off a booking before the next message",async ()=>{
  const {run}=await prepare(source("../auto-holdout/dispatch/dispatch"));
  const booking=inState(await run(),"Booking");
  assert.deepEqual([...booking.keys()].sort(),["Revise","SetBudget","Withdraw"]);
  for (const s of booking.values()) {
    assert.equal(s.inputs.at(-2).event.kind,"Select");
    assert.ok(s.inputs.at(-2).event.timerId>0);
    assert.deepEqual(s.writes,["Press.book"]);
    assert.equal(s.attempts.at(-1).status,"Dispatched");
  }
});

test("a scan and cancel after a reboot both see the recovery read in flight",async ()=>{
  const {run,tables,d}=await prepare(source("view-split/pickup"),true);
  const report=await run();
  const after=inState(report,"AfterCrash");
  assert.deepEqual([...after.keys()].sort(),["Cancel","Scan"]);
  for (const s of after.values()) {
    assert.equal(s.inputs.at(-2).event.kind,"Locker.release::UncertainCrash");
    assert.equal(s.reboots.length,1);
    assert.deepEqual([s.reboots[0].kind,s.reboots[0].boot,s.reboots[0].attemptId],["Locker.release",1,2]);
    assert.deepEqual(s.attempts.map(a=>a.status),["Settled","Settled","Dispatched"]);
    assert.deepEqual(s.writes,["Locker.release"]);
  }
  assert.match(callerActionLines(report,d).join("\n"),/reopened after an abandoned write/);
  const stale=structuredClone(tables);
  stale.digest="different";
  assert.equal(inState(await run(undefined,stale),"AfterCrash").size,0);
  report.samples.find(s=>s.reboots).reboots[0].boot++;
  assert.equal(checkedActions(report,d),undefined);
});

for (const [name,sql] of [
  ["filed request","UPDATE outbox SET payload_json=json_set(payload_json,'$.counted',-1)"],
  ["caller ID","DELETE FROM consumed_events WHERE event_id LIKE 'action-%'"]
]) test("changing the "+name+" during an ignored event withdraws the result",async t=>{
  const {run,d}=await prepare(depot);
  const dispatch=SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(machine,id,event) {
    const answer=dispatch.call(this,machine,id,event);
    if (event.eventId?.startsWith("action-")) this.db.exec(sql);
    return answer;
  });
  const result=await run();
  assert.equal(result.status,"disagreement",result.error);
  assert.deepEqual(callerActionLines(result,d),[]);
});
