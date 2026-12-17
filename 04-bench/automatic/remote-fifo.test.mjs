import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {replyRows} from "../../compiler/bin/model/decision-replies.mjs";
import {remoteLines} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {gamma} from "./choice-cases.mjs";

const scheduler=join(import.meta.dirname,"../exp1-scheduler/scheduler.gamma");
const payout=join(import.meta.dirname,"../exp2-payout/payout.gamma");
const archive=x=>JSON.parse(JSON.stringify(x));

async function inspect(t,file,expected) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-remote-fifo-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {digest,bindings}=await compile(gamma,file);
  const report=archive(await remoteRules(gamma,file,digest,dir));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRemoteRules(report,digest).filter(r=>r.claim.fifo?.decision);
  assert.equal(rows.length,2,JSON.stringify(report.rows.filter(r=>r.status!=="proved")));
  for (const {claim,proof} of rows) {
    const path=join(dir,proof.file);
    assert.equal(hash(readFileSync(path)),proof.digest);
    assert.deepEqual(proof.expected,expected);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),expected);
    assert.deepEqual(claim.fifo.possible,["Approve"]);
  }
  for (const edit of [
    r=>delete r.buffered,r=>r.buffered.pop(),r=>r.claim.fifo.closure.pop(),r=>r.buffered[0].batch.before.reverse(),
    r=>r.buffered.at(-1).batch.order[0].next.tag="changed",r=>r.buffered.at(-1).outbox.pop(),
    r=>r.buffered.at(-1).batch.alarms.pop(),r=>r.buffered[0].state.tag="changed",
  ]) {
    const stale=archive(report);
    const row=stale.rows.find(r=>r.buffered);
    edit(row);
    assert.throws(()=>checkBuffered(row));
    assert.deepEqual(checkedRemoteRules(stale,digest),[]);
  }
  const decisions=replyRows({remoteRules:report},digest,[]);
  for (const lines of [remoteLines(report,digest),[...decisions.byState.values()].flat()]) {
    const text=lines.join("\n");
    assert.equal(text.match(/before caller replay/g)?.length,2);
    assert.equal(text.match(/examples with two earlier Approve inputs/g)?.length,2);
    if (file===scheduler) assert.match(text,/WaitingApproval → commit Completed · no active timer · 1 still buffered/);
    else {
      assert.match(text,/Checking → commit Checking · active CheckTimedOut · 2 still buffered/);
      assert.match(text,/WaitingApproval → commit WaitingApproval · active ApprovalExpired/);
      assert.match(text,/WaitingApproval → commit Paying · Bank.bank_payout Pending · no active timer/);
    }
  }
  return {rows,bindings};
}

// Independent SQLite adapter. No input, output or timing comes from
// the certificate, discovery build or symbolic search.
function store(t,m,init) {
  let now=31;
  const trace=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>now,
    onTrace:x=>trace.push([x.phase,x.eventKind,x.stateTag])});
  t.after(()=>db.close());
  db.createInstance(m,"id",init);
  const send=event=>db.dispatchEvent(m,"id",event);
  return {trace,
    claim:()=>db.claimPendingOutbox("id",now,m.protocol.command),
    approve:(eventId,payload)=>assert.ok(send({kind:"Approve",eventId,payload}).deferred),
    reply:({kind,attemptId,claimGen},at,tag,payload)=>{
      now=at;
      return send({kind:kind+"::"+tag,attemptId,claimGen,...payload!==undefined && {payload}}).state;
    },
    queued:()=>db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
      .map(x=>JSON.parse(x.event_json).payload),
    alarms:()=>db.db.prepare("SELECT name,due_at_ms,status FROM timers ORDER BY timer_id").all()
      .map(x=>[x.name,x.due_at_ms,x.status])
  };
}

test("a child result enters WaitingApproval before the first queued caller completes it",async t=>{
  const {rows,bindings}=await inspect(t,scheduler,["sat","unsat"]);
  assert.deepEqual(rows.map(r=>r.event),["ChildRuntime.run_child::Done","ChildRuntime.probe_child::Found"]);
  for (const [probe,r] of rows.entries()) {
    const [direct]=r.examples,[queued]=r.buffered;
    const {before,order,inbox,alarms}=queued.batch;
    assert.deepEqual(r.claim.cells[0].values,[{field:"saved.result",type:"String",value:{key:"input"}}]);
    assert.equal(r.claim.cells[0].options[0].kind,"copy");
    assert.deepEqual(order[0].next,direct.state);
    assert.deepEqual(order.map(d=>d.next.tag),["WaitingApproval","Completed"]);
    assert.deepEqual(queued.state.value,{result:direct.inputs.at(-1).event.payload,approver:before[0].payload});
    assert.notEqual(queued.state.value.result,queued.state.value.approver);
    assert.deepEqual(inbox,[before[1]]);
    assert.equal(alarms.at(-1).status,"Cancelled");
    assert.deepEqual(queued.timers,[]);
    const db=store(t,bindings.taskSchedulerMachine,{taskId:"west",childId:"child",safeWindowMs:{tag:"None"}});
    let [work]=db.claim();
    if (probe) {
      assert.equal(db.reply(work,10031,"TimedOut").tag,"Running");
      [work]=db.claim();
      assert.equal(work.kind,"ChildRuntime.probe_child");
    }
    db.approve("A","Ada");
    db.approve("B","Ben");
    const at=probe?10127:127;
    assert.deepEqual(db.reply(work,at,probe?"Found":"Done","result-1"),
      {tag:"Completed",value:{result:"result-1",approver:"Ada"}});
    assert.deepEqual(db.trace.slice(-2),[["Step",r.event,"WaitingApproval"],["Replay","Approve","Completed"]]);
    assert.deepEqual(db.queued(),["Ben"]);
    assert.deepEqual(db.alarms(),[["RunTimeout",30031,"Cancelled"],["ApprovalExpired",at+60000,"Cancelled"]]);
  }
});

test("either check can finish first or release a pair of deferred approvals on the second Pass",async t=>{
  const {rows,bindings}=await inspect(t,payout,["sat","unsat","sat","sat","unsat","unsat"]);
  for (const [i,r] of rows.entries()) {
    const check=i?"compliance":"budget", sibling=i?"budget":"compliance";
    assert.equal(r.event,"Checks.run_"+check+"::Pass");
    assert.equal(r.claim.fresh.liveFlag,"saved."+check+".#isSome");
    assert.deepEqual(r.claim.excluded.map(x=>x.index),[2]);
    assert.deepEqual(r.examples.map(x=>x.index),[0,1]);
    assert.deepEqual(r.buffered.map(x=>[x.example,x.state.tag]),[[0,"Checking"],[1,"WaitingApproval"],[1,"Paying"]]);
    const [held,rejected,accepted]=r.buffered;
    assert.deepEqual(held.batch.before,held.batch.inbox);
    assert.equal(held.state.value[check].tag,"None");
    assert.deepEqual(held.state.value[sibling],r.examples[0].prior.value[sibling]);
    assert.deepEqual(rejected.batch.order.map(d=>d.entered),[true,false,false]);
    assert.deepEqual(rejected.timers,r.examples[1].timers);
    assert.deepEqual(accepted.batch.order.map(d=>[d.next.tag,d.queued]),
      [["WaitingApproval",[]],["WaitingApproval",[]],["Paying",[3]]]);
    assert.equal(accepted.outbox[2].kind,"Bank.bank_payout");
    assert.equal(accepted.outbox[2].status,"Pending");
    const [a,b]=accepted.batch.before;
    assert.notEqual(a.payload.who,b.payload.who);
    assert.equal(accepted.outbox[2].payload.token.approver,b.payload.who);
    assert.deepEqual(accepted.timers,[]);
    assert.deepEqual(accepted.views,rejected.views);
    const db=store(t,bindings.payoutFlowMachine,{req:"East",amount:37});
    const checks=db.claim(), bad={who:"Bad",sig:"no",epoch:1}, good={who:"Ada",sig:"sig:East:Ada",epoch:7};
    db.approve("A",bad);
    db.approve("B",good);
    const first=db.reply(checks[i],127,"Pass");
    assert.deepEqual(first,{tag:"Checking",value:{[check]:{tag:"None"},
      [sibling]:{tag:"Some",value:{checkId:"East:"+sibling}}}});
    assert.deepEqual(db.queued(),[bad,good]);
    const token={req:"East",approver:"Ada",epoch:7}, key="payout:East", cutoff=251+6*86400000;
    assert.deepEqual(db.reply(checks[1-i],251,"Pass"),
      {tag:"Paying",value:{token,key,attempts:1,safeUntil:cutoff}});
    assert.deepEqual(db.queued(),[]);
    assert.deepEqual(db.alarms(),[["CheckTimedOut",30031,"Cancelled"],["ApprovalExpired",251+86400000,"Cancelled"]]);
    const [bank]=db.claim();
    assert.deepEqual([bank.kind,bank.payload,bank.safeUntilMs,bank.timeoutMs],
      ["Bank.bank_payout",{token,key,amount:37},cutoff,10000]);
  }
});
