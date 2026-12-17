import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {checkedRemoteCoverage,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const once=sources["7f9c"], replies=["Crew.dispatch::Issued","Crew.find::Found"];
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
const notice=number=>({kind:"Notice",payload:{number}});
const move=yard=>({kind:"Move",payload:{yard}});
async function inspect(t,text) {
  const {file,dir}=fixture(t,text), {digest,bindings}=await compile(gamma,file);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,digest,dir)));
  assert.ok(checkedRemoteCoverage(report,digest),report.error);
  return {dir,report,bindings,m:bindings.recallMachine};
}

// Handwritten shop histories. An earlier failed lookup can issue a retry
// before the successful command whose callers we are about to buffer.
function shop(m,queue,{serial="S",ticket="T",retry=false,lookup=false,clear=false}={}) {
  let now=1;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"shop",nowMs:()=>now});
  const send=event=>db.dispatchEvent(m,"id",event);
  function reply(tag) {
    const claims=db.claimPendingOutbox("id",now,m.protocol.command);
    assert.equal(claims.length,1);
    const [{kind,attemptId,claimGen}]=claims;
    assert.equal(kind,["Found","Missing"].includes(tag)?"Crew.find":"Crew.dispatch");
    if (tag==="TimedOut") now+=5000;
    return send({kind:kind+"::"+tag,attemptId,claimGen,...["Issued","Found"].includes(tag) && {payload:ticket}});
  }
  try {
    db.createInstance(m,"id",{serial,firstYard:"north"});
    send({...notice(12),eventId:"first"});
    if (clear) {
      now+=1000;
      const [timer]=db.findDueTimers("id",now);
      assert.equal(timer.name,"Clear");
      send({kind:timer.name,timerId:timer.timerId,payload:{at:timer.dueAtMs}});
    }
    if (retry) { reply("TimedOut"); reply("Missing"); }
    if (lookup) reply("TimedOut");
    for (const [i,e] of queue.entries()) assert.equal(send({...e,eventId:"early-"+i}).deferred,true);
    const {state}=reply(lookup?"Found":"Issued");
    const pending=db.db.prepare("SELECT kind,payload_json FROM outbox WHERE status='Pending'").all();
    return {state,pending:pending.map(q=>[q.kind,JSON.parse(q.payload_json)])};
  } finally { db.close(); }
}

test("fresh FIFO exclusions keep all four ordered trials and both commit inductions",async t=>{
  const {dir,report,m}=await inspect(t,once);
  assert.equal(report.totals.complete,6);
  assert.deepEqual(report.rows.filter(r=>r.fifoExclusions).map(r=>r.event),replies);
  const orders=[["Move","Move"],["Move","Notice"],["Notice","Move"],["Notice","Notice"]];
  for (const row of report.rows.filter(r=>r.fifoExclusions)) {
    const {claim,buffered,commit,proof,fifoExclusions:x}=row;
    assert.equal(claim.fresh.fifo,true);
    assert.match(x.scope,/Fresh starts.*migration.*restored or replaced state.*earlier releases/);
    assert.deepEqual(x.destinations,["Sending"]);
    assert.deepEqual(x.goals,orders.slice(1).map(order=>({example:0,order,tag:"Sending"})));
    assert.deepEqual(buffered.map(t=>t.batch.before.map(e=>e.kind)),orders);
    assert.ok(buffered.every(t=>t.state.tag==="Ready" && !t.batch.inbox.length));
    assert.equal(commit.status,"proved",commit.reason);
    assert.ok(commit.graph[0].routes.some(r=>r.entered && r.to==="Sending"));
    assert.deepEqual(commit.extended,[]);
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(proof.expected,["sat","unsat","sat","unsat"]);
    assert.deepEqual(solve(script),proof.expected);
    const lines=script.split("\n"), start=lines.findIndex(s=>s.startsWith("; FIFO evidence "));
    assert.ok(start>0);
    assert.equal(hash(lines.slice(start+1).join("\n")),x.proof.digest);
    // Change the postcondition to model a Move that saves zero.
    const move=lines.findIndex(s=>s.startsWith("; replay/Ready on Move -> replay/Ready"));
    assert.ok(move>start);
    const post=lines.findIndex((s,j)=>j>move && s.trim().startsWith("(not "));
    lines[post]=lines[post].replace(/\(>= x\d+ 1\)/,"(>= 0 1)");
    assert.deepEqual(solve(lines.join("\n")),["sat","unsat","sat","sat"]);
  }
  const queue=[notice(81),move("east"),notice(0),notice(12),move("west"),notice(Number.MAX_SAFE_INTEGER)];
  for (const lookup of [false,true]) for (const retry of [false,true])
    assert.deepEqual(shop(m,queue,{lookup,retry}),{
      state:{tag:"Ready",value:{latest:12,yard:"west",ticket:"T"}},pending:[]});

  for (const edit of [
    r=>delete r.fifoExclusions, r=>delete r.claim.fresh, r=>delete r.proof.fifo,
    r=>r.fifoExclusions.goals.shift(), r=>r.fifoExclusions.goals.reverse(), r=>r.buffered.pop(),
    r=>r.fifoExclusions.destinations.push("Ready"), r=>r.fifoExclusions.states.pop(),
    r=>r.fifoExclusions.proof.digest="other", r=>r.proof.expected.pop(), r=>r.proof.digest="other",
    r=>r.buffered[1].batch.order[1].next.value.latest=0
  ]) {
    const {evidence,...rest}=structuredClone(report);
    const row=rest.rows.find(r=>r.fifoExclusions);
    edit(row);
    assert.throws(()=>checkBuffered(row));
    assert.equal(checkedRemoteCoverage({...rest,evidence:hash(JSON.stringify(rest))},report.digest),undefined);
  }
});

for (const [change,text,options] of [
  ["intervening move",once.replace("yard: m.yard","yard: m.yard, latest: 0"),{}],
  ["start argument",once.replace("log.latest == 0",'(log.latest == 0 || serial == "again")'),{serial:"again"}],
  ["reply payload",once.replace("log.latest == 0",'(log.latest == 0 || log.ticket == "again")'),{ticket:"again"}],
  ["timer",once.replace("state Sending(order) {",
    "state Sending(order) after 1s => Clear {\n    on Clear => stay Sending(order with { notice: 0 })"),{clear:true}],
  ["earlier retry",once.replace("enter Sending(order)\n    }\n    on Crew.find::TimedOut",
    "enter Sending(order with { notice: 0 })\n    }\n    on Crew.find::TimedOut"),{retry:true}]
]) test("a reachable dispatch cannot be excluded after a different "+change,async t=>{
  const {report,m}=await inspect(t,text);
  for (const [i,event] of replies.entries()) {
    const {state,pending}=shop(m,[move("new"),notice(91)],{...options,lookup:!!i});
    const order={notice:91,yard:"new"};
    assert.deepEqual(state,{tag:"Sending",value:order});
    assert.deepEqual(pending,[["Crew.dispatch",{order,serial:options.serial??"S"}]]);
    const row=report.rows.find(r=>r.event===event);
    assert.equal(row.status,"open");
    assert.match(row.reason,/No FIFO witness for Sending/);
    assert.equal(row.fifoExclusions,undefined);
  }
});

test("a guard refusing a pair cannot be replaced by a fresh exclusion",async t=>{
  const text=once.replace("external Crew {","external Crew {\n  emit mark(who: String)")
    .replace("stay Ready(log with","emit Crew.mark(m.yard) stay Ready(log with")+
    "\ncontract { enforce closed on Crew.mark(who) => who != who }\n";
  const {report}=await inspect(t,text);
  for (const event of replies) {
    const row=report.rows.find(r=>r.event===event);
    assert.equal(row.status,"open");
    assert.match(row.reason,/No FIFO witness for Ready/);
    assert.ok(row.gaps.includes("ContractError"));
  }
});

test("a persisted reset during a real FIFO trial withdraws all reply credit",async t=>{
  const {file}=fixture(t,once), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    const buffered=event.kind===replies[0] && this.db.prepare("SELECT 1 FROM deferred_inbox").get();
    const result=dispatch.call(this,m,id,event,...args);
    if (buffered) changed+=this.db.prepare(
      "UPDATE envelopes SET state_json=json_set(state_json,'$.value.latest',0)").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(checkedRemoteCoverage(report,report.digest),undefined);
});

const archive=`module Archive
version 1
type Ticket { locked: Bool, owner: Nat }
event { Open { number: Nat } Rename { number: Nat } }
external Depot { send readonly inspect(number: Nat, timeout: Duration) -> Available(Bool) | TimedOut }
states v1 { Idle(Ticket) Busy(Ticket) }
machine Archive(initial: Nat) uses Depot {
  init() => enter Idle(Ticket { locked: false, owner: initial })
  state Idle(d) {
    on Rename(s) => stay Idle(d with { owner: s.number })
    on Open(o) => {
      if !d.locked {
        send Depot.inspect(o.number, timeout: 5s)
        enter Busy(Ticket { locked: true, owner: d.owner })
      } else { stay Idle(d) }
    }
  }
  state Busy(d) {
    defer Open
    defer Rename
    on Depot.inspect::Available(b) => enter Idle(d)
    on Depot.inspect::TimedOut => enter Idle(d)
  }
}`;

test("a Boolean invariant can exclude a replay state separately for each reply",async t=>{
  const {report}=await inspect(t,archive);
  assert.equal(report.totals.complete,2);
  for (const row of report.rows) {
    assert.deepEqual(row.fifoExclusions.destinations,["Busy"]);
    assert.equal(row.buffered.length,4);
    assert.equal(row.commit.status,"proved");
  }
  const {report:changed}=await inspect(t,archive.replace("Available(b) => enter Idle(d)",
    "Available(b) => enter Idle(d with { locked: b })"));
  const [answer,timeout]=changed.rows;
  assert.equal(answer.status,"open");
  assert.equal(answer.fifoExclusions,undefined);
  assert.deepEqual(timeout.fifoExclusions.destinations,["Busy"]);
});

test("a third buffered caller can reach a state that every pair misses",async t=>{
  const longer=archive.replace("owner: d.owner","owner: 0").replace("!d.locked","!d.locked || d.owner == 2")
    .replace("stay Idle(d with { owner: s.number })",
      "if d.owner == 0 { stay Idle(d with { owner: 1 }) } else { stay Idle(d with { owner: 2 }) }");
  const {report,bindings:{archiveMachine:m}}=await inspect(t,longer);
  for (const row of report.rows) {
    assert.equal(row.status,"open");
    assert.match(row.reason,/No FIFO witness for Busy/);
  }
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"archive",nowMs:()=>1});
  t.after(()=>db.close());
  const send=e=>db.dispatchEvent(m,"item",e);
  db.createInstance(m,"item",{initial:5});
  send({kind:"Open",eventId:"first",payload:{number:20}});
  const [{attemptId,claimGen}]=db.claimPendingOutbox("item",1,m.protocol.command);
  for (const [i,kind] of ["Rename","Rename","Open"].entries())
    assert.ok(send({kind,eventId:"item-"+i,payload:{number:i}}).deferred);
  const {state}=send({kind:"Depot.inspect::Available",payload:true,attemptId,claimGen});
  assert.deepEqual(state,{tag:"Busy",value:{owner:0,locked:true}});
  const [pending]=db.db.prepare("SELECT payload_json FROM outbox WHERE status='Pending'").all();
  assert.deepEqual(JSON.parse(pending.payload_json),{number:2});
});

test("the decision view gives the fresh scope and omits the excluded conditional branch",t=>{
  const {file,dir}=fixture(t,once);
  const out=execFileSync(gamma,["review",file,"--decisions","--out","proof"],
    {cwd:dir,encoding:"utf8",timeout:120000});
  assert.equal(out.match(/Fresh starts only · earlier callers cannot enter Sending during this reply/g)?.length,2);
  assert.match(out,/Excludes migration, restored or imported state and earlier releases/);
  assert.match(out,/all inputs consumed/);
  assert.doesNotMatch(out,/first Notice to enter Sending|→ commit Sending/);
  const r=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.equal(r.evidence.remoteRules.totals.complete,6);
  assert.equal(r.evidence.remoteRules.rows.filter(x=>x.fifoExclusions).length,2);
});
