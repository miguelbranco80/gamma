import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkCommit} from "../../compiler/bin/model/remote-commit.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {gamma} from "./choice-cases.mjs";

async function inspect(t,file,expected) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-commit-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {bindings,digest}=await compile(gamma,file);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,digest,dir)));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRemoteRules(report,digest).filter(r=>r.claim.fifo?.decision);
  assert.equal(rows.length,2);
  for (const row of rows) {
    const {proof,status,reason}=row.commit;
    assert.equal(status,"proved",reason);
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(proof.expected,expected);
    assert.deepEqual(execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/),expected);
    assert.match(remoteBranches(row.event,row).join("\n"),/Proved at commit for any number of earlier Approve/);
  }
  return {rows,bindings,report,digest};
}

// Independent fixed histories. No examples, counters or guards come
// from the induction certificate or the search that produced it.
function store(t,m,args) {
  let now=41;
  const trace=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"fixed",nowMs:()=>now,
    onTrace:x=>trace.push([x.phase,x.eventKind,x.stateTag])});
  t.after(()=>db.close());
  db.createInstance(m,"fixed",args);
  const send=e=>db.dispatchEvent(m,"fixed",e);
  return {trace,
    claim:()=>db.claimPendingOutbox("fixed",now,m.protocol.command),
    queue:xs=>xs.forEach((payload,i)=>assert.ok(send({kind:"Approve",payload,eventId:"a-"+i}).deferred)),
    inbox:()=>db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
      .map(r=>JSON.parse(r.event_json).payload),
    work:()=>db.db.prepare("SELECT attempt_id,kind,status FROM outbox ORDER BY attempt_id").all().map(Object.values),
    timers:()=>db.db.prepare("SELECT name,due_at_ms,status FROM timers ORDER BY timer_id").all().map(Object.values),
    reply:({kind,attemptId,claimGen},at,tag,payload)=>{
      now=at;
      return send({kind:kind+"::"+tag,attemptId,claimGen,...payload!==undefined && {payload}}).state;
    }
  };
}

test("the first queued approval completes either child result and leaves the entire suffix",async t=>{
  const file=join(import.meta.dirname,"../exp1-scheduler/scheduler.gamma");
  const {rows,bindings}=await inspect(t,file,["sat","unsat","sat","unsat","unsat"]);
  assert.deepEqual(rows.map(r=>r.event),["ChildRuntime.run_child::Done","ChildRuntime.probe_child::Found"]);
  for (const row of rows) {
    const [{routes}]=row.commit.graph;
    assert.deepEqual(routes.map(r=>[r.entered,r.to,r.terminal,r.requests]),[[true,"Completed",true,[]]]);
    assert.match(remoteBranches(row.event,row).join("\n"),/first Approve → commit Completed · ApprovalExpired cancelled/);
  }
  for (const probe of [true,false]) for (const n of [0,1,7,67]) {
    const run=store(t,bindings.taskSchedulerMachine,{taskId:"red",childId:"job",safeWindowMs:{tag:"None"}});
    let [work]=run.claim();
    if (probe) {
      assert.equal(run.reply(work,10041,"TimedOut").tag,"Running");
      [work]=run.claim();
      assert.equal(work.kind,"ChildRuntime.probe_child");
    }
    const xs=Array.from({length:n},(_,i)=>"caller-"+i), at=probe?10125:125;
    run.queue(xs);
    const result=run.reply(work,at,probe?"Found":"Done","value");
    assert.deepEqual(result,n?{tag:"Completed",value:{result:"value",approver:"caller-0"}}:
      {tag:"WaitingApproval",value:{result:"value",notes:{tag:"None"}}});
    assert.deepEqual(run.inbox(),xs.slice(1));
    assert.equal(run.trace.filter(x=>x[0]==="Replay").length,Number(n>0));
    assert.ok(run.work().every(q=>q[2]==="Settled"));
    assert.deepEqual(run.timers(),[["RunTimeout",30041,"Cancelled"],["ApprovalExpired",at+60000,n?"Cancelled":"Active"]]);
  }
});

test("only the first caller entering Paying issues a request, regardless of either surrounding length",async t=>{
  const file=join(import.meta.dirname,"../exp2-payout/payout.gamma"), step=["sat","unsat"];
  const {report,digest,rows,bindings}=await inspect(t,file,[...step,"unsat",...step,...step,...step,...step,"unsat"]);
  assert.deepEqual(rows.map(r=>r.event),["Checks.run_budget::Pass","Checks.run_compliance::Pass"]);
  for (const row of rows) {
    const [hold,active]=row.commit.graph, [trial]=row.commit.extended;
    assert.deepEqual(hold,{scan:false,routes:[]});
    assert.deepEqual(active.routes.map(r=>[r.to,r.entered,r.requests.map(x=>x.operation)]),
      [["Paying",true,["Bank.bank_payout"]],["WaitingApproval",false,[]]]);
    assert.deepEqual(trial.batch.order.map(d=>[d.ignored,d.queued]),
      [[false,[]],[false,[]],[false,[3]],[true,[]],[true,[]]]);
    assert.match(remoteBranches(row.event,row).join("\n"),/only that caller queues Bank.bank_payout \(pending\)/);
  }
  for (const edit of [x=>x.proof.expected.pop(),x=>x.graph[1].routes.pop(),x=>x.extended.pop(),
    x=>x.extended[0].batch.order.at(-1).ignored=false,x=>x.extended[0].outbox.at(-1).status="Cancelled",
    x=>x.extended[0].batch.order[3].queued.push(3),x=>x.extended[0].batch.alarms.at(-1).status="Active"]) {
    const copy=structuredClone(report), row=copy.rows.find(r=>r.commit);
    edit(row.commit);
    assert.throws(()=>checkCommit(row,digest));
    assert.deepEqual(checkedRemoteRules(copy,digest),[]);
  }
  for (const index of [0,1]) for (const [bad,good] of [[0,0],[33,0],[0,17],[7,1],[29,33]]) {
    const run=store(t,bindings.payoutFlowMachine,{req:"east",amount:19});
    const checks=run.claim();
    const xs=Array.from({length:bad+good},(_,i)=>({who:"user-"+i,epoch:i+1,sig:i<bad?"bad":"sig:east:user-"+i}));
    run.queue(xs);
    assert.equal(run.reply(checks[index],124,"Pass").tag,"Checking");
    assert.deepEqual(run.inbox(),xs);
    assert.deepEqual(run.timers(),[["CheckTimedOut",30041,"Active"]]);
    const final=run.reply(checks[1-index],322,"Pass");
    assert.deepEqual(run.inbox(),[]);
    assert.equal(run.trace.filter(x=>x[0]==="Replay").length,xs.length);
    assert.deepEqual(run.timers(),[["CheckTimedOut",30041,"Cancelled"],
      ["ApprovalExpired",322+86400000,good?"Cancelled":"Active"]]);
    const newWork=run.work().slice(2);
    assert.deepEqual(newWork,good?[[3,"Bank.bank_payout","Pending"]]:[]);
    if (!good) { assert.equal(final.tag,"WaitingApproval"); continue; }
    const token={req:"east",approver:"user-"+bad,epoch:bad+1},key="payout:east",safeUntil=322+6*86400000;
    assert.deepEqual(final,{tag:"Paying",value:{token,key,attempts:1,safeUntil}});
    const [bank]=run.claim();
    assert.deepEqual(bank.payload,{token,key,amount:19});
    assert.equal(bank.safeUntilMs,safeUntil);
  }
});
