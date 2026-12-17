// Decide the expected result from the input, independently of both
// Gamma's route projection and the generated step function. Compare the
// rule and the committed SQLite rows separately with that expectation.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {branches} from "../../compiler/bin/model/decision-rows.mjs";
import {countEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";
import {programs} from "./edits.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(new URL("./original.gamma",import.meta.url),"utf8");
const start={job:"R-19",dock:"Lac",van:"V3",target:4};
const supply={ready:16,floor:3,spaces:9,revision:37};
const order={job:"R-19",dock:"Lac",van:"V3",bikes:4,revision:37};
const leaves=(key,x)=>Object.fromEntries(Object.entries(x).map(([name,value])=>[key+"."+name,value]));

async function fixture(t,body=source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-caller-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"input.gamma");
  writeFileSync(file,body);
  const plan=inductionPlan(bin,file,undefined,{events:true}), d=plan.digest;
  const report=JSON.parse(JSON.stringify(await eventRules(bin,file,d,dir,{direct:true})));
  const [row]=checkedRules(report,d);
  return {plan,dir,file,d,row,report};
}

function expected(id,input,now,saved) {
  const {deadline}=saved;
  const dock=input.dock===start.dock, van=input.van===start.van;
  const cancelled=[["Cancelled",deadline]];
  if (id==="m10"?now>deadline:now>=deadline) {
    const value={status:"Expired",bikes:0,code:""};
    return {to:"Finished",value,entered:true,fields:leaves("saved",value),alarms:cancelled};
  }
  if (id==="m03"?dock||van:dock&&van) {
    const safeUntil=id==="m07"?now+90000:deadline;
    return {to:"Reserving",value:order,entered:true,alarms:cancelled,
      fields:{...leaves("saved",order),...leaves("sent.order",order),timeout:5000,safeUntil},
      send:["Fleet.hold",{order},5000,safeUntil]};
  }
  const entered=id==="m12";
  return {to:"Scanning",value:saved,entered,
    fields:{"saved.deadline":deadline,...leaves("saved.order",order)},
    alarms:entered?[...cancelled,["Active",now+90000]]:[["Active",deadline]]};
}

function exercise(id,machine,cells) {
  let now=100;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now});
  try {
    const timers=db.db.prepare("SELECT status,due_at_ms FROM timers WHERE instance_id=? ORDER BY timer_id");
    const sent=db.db.prepare("SELECT kind,payload_json,timeout_ms,safe_until_ms FROM outbox WHERE instance_id=? AND status='Pending'");
    for (const dock of [start.dock,"West"]) for (const van of [start.van,"V2"])
      for (const delta of [-89999,-1,0,1]) {
        const input={dock,van}, key=[dock,van,delta].join("/");
        db.createInstance(machine,key,start);
        const [{attemptId,claimGen}]=db.claimPendingOutbox(key,now);
        now+=11;
        const saved={order,deadline:now+90000};
        const opened=db.dispatchEvent(machine,key,{kind:"Fleet.inspect::Open",attemptId,claimGen,payload:supply});
        assert.deepEqual(opened.state,{tag:"Scanning",value:saved});
        now=saved.deadline+delta;
        const e=expected(id,input,now,saved), vars={start,saved,now,input};
        const selected=cells.filter(c=>matchesCondition(c.condition,vars));
        assert.equal(selected.length,1);
        const [c]=selected;
        assert.deepEqual([c.to,c.entered,c.terminal,c.queue?.operation,c.queue?.kind,c.arm,c.unknown],
          [e.to,e.entered,e.to==="Finished",e.send?.[0],e.send?"write":undefined,
            e.alarms.length===2?{event:"WindowClosed",delayMs:90000}:undefined,[]]);
        assert.deepEqual(Object.fromEntries(c.values.map(v=>[v.field,valueAt(v.value,vars)])),e.fields);
        const {state}=db.dispatchEvent(machine,key,{kind:"Scan",payload:input,eventId:"driver"});
        assert.deepEqual(state,{tag:e.to,value:e.value});
        assert.deepEqual(timers.all(key).map(r=>[r.status,r.due_at_ms]),e.alarms);
        assert.deepEqual(sent.all(key).map(r=>[r.kind,JSON.parse(r.payload_json),r.timeout_ms,r.safe_until_ms]),
          e.send?[e.send]:[]);
      }
  } finally { db.close(); }
}

for (const {id,source:body} of programs(source)) test(id+" checks both IDs and the exact millisecond",async t=>{
  const {plan,file,d,row,dir,report}=await fixture(t,body);
  const p=await enforcedProgram(bin,file);
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(row?.complete,true,report.rows[0].reason);
  assert.deepEqual([row.state,row.event,row.examples.length,row.targets],["Scanning","Scan",3,3]);
  const coverage=countEvents(plan,p,{eventRules:report});
  assert.equal(coverage.totals.complete,coverage.totals.handlers);
  const proof=join(dir,row.proof.file);
  assert.equal(hash(readFileSync(proof)),row.proof.digest);
  assert.deepEqual(execFileSync("z3",[proof],{encoding:"utf8"}).trim().split("\n"),["sat","sat","sat","unsat"]);
  exercise(id,p.machine,row.claim.cells);
  const text=branches("Scan",row.claim).join("\n");
  assert.ok(text.includes(id==="m03"?"input.dock = start.dock or input.van = start.van":
    "input.dock = start.dock and input.van = start.van"));
  assert.ok(text.includes(id==="m10"?"now ≤ saved.deadline":"now < saved.deadline"));
  assert.ok(text.includes(id==="m07"?"safe_until = now + 90s":"safe_until = saved.deadline"));
  assert.ok(text.includes(id==="m12"?"arm WindowClosed in 90s":"stay in Scanning"));
  assert.match(text,/next and sent\.order copy bikes, dock, job, revision, van from saved\.order/);
  const held=row.examples.find(x=>x.request), when=held.inputs.at(-1).atMs;
  assert.equal(when,held.prior.value.deadline-Number(id!=="m10"));
  assert.equal(held.request.safeUntilMs,id==="m07"?when+90000:held.prior.value.deadline);
  const wait=row.examples.find(x=>x.state.tag==="Scanning");
  assert.equal(wait.timers[0].due,id==="m12"?wait.inputs.at(-1).atMs+90000:wait.prior.value.deadline);
  const scan=held.inputs.at(-1).event.payload;
  assert.equal(Number(scan.dock===held.context.dock)+Number(scan.van===held.context.van),id==="m03"?1:2);
  if (id==="m02") return assert.equal(row.replays,undefined);
  const moved=row.replays.find(x=>x.movedFrom!==undefined), direct=row.examples[moved.movedFrom];
  const early=moved.batch.order[moved.decision], late=direct.batch.order[direct.decision];
  assert.equal(early.phase,"Replay");
  assert.deepEqual([early.input.payload,moved.context,moved.prior],[late.input.payload,direct.context,direct.prior]);
  assert.ok(early.atMs<late.atMs);
  assert.equal(late.next.tag,"Finished");
  assert.equal(early.next.tag,"Reserving");
  assert.notEqual(moved.index,direct.index);
  assert.equal(row.examples[moved.example].index,moved.index);
  assert.match(eventRuleLines(report,d).join("\n"),/same Scan payload and prior state.*FIFO replay/);
});

test("a complete but wrong partition fails the exit proof, including changed effects",async t=>{
  const {plan,d,row,report}=await fixture(t);
  const h=plan.handlers.find(h=>h.from==="Scanning" && h.event==="Scan");
  const change=(c,k,value)=>c.values.find(v=>v.field===k).value=value;
  for (const edit of [
    ([,yes,no])=>{yes.condition.rule[1][0]="or";no.condition.rule[1][1][0]="or";},
    ([late,yes,no])=>{late.condition.rule[0][0]=">";yes.condition.rule[0][0]="<=";no.condition.rule[0][0]="<=";},
    ([,yes])=>change(yes,"safeUntil",{key:"now",delta:90000}),
    ([,yes])=>change(yes,"sent.order.job",{key:"saved.order.van"}),
    ([,yes])=>change(yes,"saved.dock",{key:"input.dock"}),
    ([,yes])=>change(yes,"timeout",{literal:6000}),
    ([,,no])=>{no.entered=true;no.arm={event:"WindowClosed",delayMs:90000};},
  ]) {
    const cells=structuredClone(row.claim.cells);
    edit(cells);
    assert.throws(()=>proveCases(plan,h,cells),/Incomplete or conflicting|Changed event/);
  }
  const stale=structuredClone(report);
  delete stale.rows[0].replays.find(x=>x.movedFrom!==undefined).movedFrom;
  assert.deepEqual(checkedRules(stale,d),[]);
});

test("a durable cutoff changed after generation invalidates the report",async t=>{
  const proto=SqliteGammaStore.prototype, persist=proto.persistTransitionInTx;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    const result=persist.apply(this,args);
    this.db.prepare("UPDATE outbox SET safe_until_ms=safe_until_ms+1 WHERE kind='Fleet.hold'").run();
    return result;
  });
  const {report,row}=await fixture(t);
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/SQLite queue differs/);
  assert.equal(row,undefined);
});

test("changing the ignored FIFO payload cannot pass by preserving the final state",async t=>{
  const proto=SqliteGammaStore.prototype, take=proto.takeDeferredInTx;
  let changed=false;
  t.mock.method(proto,"takeDeferredInTx",function(id){
    const pending=take.call(this,id);
    if (pending.length===2) {
      pending[1].payload.van+="!";
      changed=true;
    }
    return pending;
  });
  const {report,row}=await fixture(t);
  assert.ok(changed);
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/input order/);
  assert.equal(row,undefined);
});

test("moving an input across a clock test can change just the result in one terminal state",async t=>{
  const {row,report,d}=await fixture(t,[
    "module Press","version 1","event { Open Print }",
    "states v1 { Closed Desk(Instant) terminal Done(String) }",
    "machine Press {",
    "  init() => enter Closed",
    "  state Closed { defer Print on Open => enter Desk(now + 12ms) }",
    "  state Desk(until) {",
    "    ignore Open",
    '    on Print => if now >= until { enter Done("late") } else { enter Done("ready") }',
    "  }",
    "}",
  ].join("\n"));
  assert.equal(row?.complete,true,report.rows[0].reason);
  const moved=row.replays.find(x=>x.movedFrom!==undefined);
  assert.deepEqual(row.examples[moved.movedFrom].state,{tag:"Done",value:"late"});
  assert.deepEqual(moved.state,{tag:"Done",value:"ready"});
  assert.match(eventRuleLines(report,d).join("\n"),/Done \(exit 1\).*Done \(exit 2\)/);
});

test("a later boundary trial cannot displace a passing guarded single exit",async t=>{
  const {report,d}=await fixture(t,[
    "module Hall","version 1","event { Join }",
    "external Ticket {",
    "  send enter_line(arrival: Instant, cutoff: Instant, timeout: Duration) -> Held | TimedOut | UncertainCrash",
    "}",
    "states v1 { Lobby(Instant) Waiting terminal Done }",
    "machine Hall uses Ticket {",
    "  init() => enter Lobby(now + 5s)",
    "  state Lobby(limit) after 5s => Stop {",
    "    on Stop => enter Done",
    "    on Join => { send Ticket.enter_line(now, limit, timeout: 2s) enter Waiting }",
    "  }",
    "  state Waiting {",
    "    ignore Join",
    "    on Ticket.enter_line::{Held | TimedOut | UncertainCrash} => enter Done",
    "  }",
    "}",
    "contract { enforce before_limit on Ticket.enter_line(a,b) => a < b }",
  ].join("\n"));
  const row=checkedRules(report,d,{direct:true}).find(x=>x.event==="Join");
  assert.equal(row?.complete,true);
  assert.deepEqual(row.examples[0].request.payload,{arrival:0,cutoff:5000});
});
