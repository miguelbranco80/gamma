// Keep the expected post-commit states, approving caller and payment
// request independent of both the solver and the model path search.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { certifyTable,tableJobs } from "../../compiler/bin/model/reply-table.mjs";
import { checkedTables,replyTables } from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const fixture=resolve(import.meta.dirname,"../exp2-payout");
const payout=join(fixture,"payout.gamma"), original=readFileSync(payout,"utf8");
const split=original.replace('Checking | Draining | WaitingApproval | Paying | Reconciling | RetryWait => "Pending"',
  'Checking | Draining | Reconciling | RetryWait => "Pending"\n  WaitingApproval => "Approval"\n  Paying => "Paying"');
const retain=split.replace("state Paying(p) {\n    ignore Cancel, Approve",
  "state Paying(p) {\n    ignore Cancel\n    defer Approve");
const consume=retain.replace("state Reconciling(p) {\n    ignore Cancel, Approve",
  "state Reconciling(p) {\n    ignore Cancel\n    on Approve(a) => enter Cancelled");

function build(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-inbox-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  copyFileSync(join(fixture,"approval.gamma"),join(dir,"approval.gamma"));
  writeFileSync(file,source);
  const plan=inductionPlan(gamma,file);
  return {dir,file,plan,run:()=>replyTables(gamma,file,plan.digest,plan,dir)};
}

test("all post-approval and cancellation outcomes have source proofs and real guarded histories",async t=>{
  const {dir,run,plan}=build(t,original), r=await run();
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.rows.length,6);
  for (const row of r.rows.slice(0,2)) {
    assert.equal(row.status,"open");
    assert.match(row.reason,/deferred Approve.*Pass.*WaitingApproval/);
  }
  assert.equal(checkedTables(r,plan.digest).length,4);
  const drain=["Cancelled","Rejected","Draining","Draining","Draining"];
  assert.deepEqual(r.rows.slice(2).map(row=>[row.operation,row.samples.map(s=>s.state)]),[
    ["Checks.cancel_budget",drain],["Checks.cancel_compliance",drain],
    ["Bank.bank_payout",["Paid","NeedsReconciliation","Rejected","NeedsReconciliation","Reconciling","Reconciling"]],
    ["Bank.bank_lookup",["Paid","RetryWait","NeedsReconciliation","RetryWait","NeedsReconciliation"]]
  ]);
  for (const row of r.rows.slice(2)) {
    assert.deepEqual(row.claim.fifo,{buffering:["Checking"],possible:[]});
    const file=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(file)),row.proof.digest);
    const answers=execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,[...row.samples.map(()=>"sat"),"unsat"]);
    for (const s of row.samples) {
      const last=s.trace.at(-1);
      assert.equal(s.shown,["Draining","Reconciling","RetryWait"].includes(s.state)?"Pending":s.state);
      assert.equal(s.reboots.length,Number(last.event.kind.endsWith("::UncertainCrash")));
      if (row.state==="Reconciling" && s.state==="NeedsReconciliation") {
        assert.equal(last.atMs,6*86400000);
        assert.equal(last.atMs-last.claimAtMs,last.event.kind.endsWith("::TimedOut")?5000:0);
      }
    }
  }
  const retry=r.rows[4].samples[1].trace;
  assert.deepEqual(retry.slice(-4).map(s=>[s.event.kind,s.atMs]),[
    ["Bank.bank_payout::TimedOut",10000],["Bank.bank_lookup::NotFound",10000],
    ["RetryNow",15000],["Bank.bank_payout::Fatal",15000]
  ]);
  assert.equal(retry.at(-2).event.timerId,3);
  r.rows[4].claim.fifo.possible.push("Approve");
  assert.equal(checkedTables(r,plan.digest).length,3);
});

// The same second Pass can leave WaitingApproval or Paying. A second
// early valid approval can survive a nested entry when Paying defers it.
function exercise({machine:m,views},early,reverse,source) {
  let now=31;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>now});
  try {
    const req="East", amount=37;
    db.createInstance(m,req,{req,amount});
    const claim=()=>db.claimPendingOutbox(req,now,m.protocol.command);
    const queued=()=>db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
      .map(row=>JSON.parse(row.event_json).payload.who);
    const send=event=>db.dispatchEvent(m,req,event);
    const approve=(who,sig="sig:"+req+":"+who)=>send({kind:"Approve",eventId:who,payload:{who,epoch:7,sig}});
    const reply=({kind,attemptId,claimGen},tag)=>send({kind:kind+"::"+tag,attemptId,claimGen}).state;
    const checks=claim();
    if (reverse) checks.reverse();
    if (early) {
      assert.ok(approve("Bad","no").deferred);
      assert.ok(approve("Ada").deferred);
      assert.ok(approve("Jin").deferred);
    }
    assert.equal(reply(checks[0],"Pass").tag,"Checking");
    assert.deepEqual(queued(),early?["Bad","Ada","Jin"]:[]);
    const state=reply(checks[1],"Pass");
    assert.equal(views.v1(state),early?"Paying":"Approval");
    if (!early) {
      assert.deepEqual(claim(),[]);
      assert.equal(approve("Ada").state.tag,"Paying");
    }
    const retained=early && source!==split;
    assert.deepEqual(queued(),retained?["Jin"]:[]);
    const bank=claim();
    assert.equal(bank.length,1);
    assert.equal(bank[0].kind,"Bank.bank_payout");
    assert.deepEqual(bank[0].payload,{amount,key:"payout:East",token:{req,approver:"Ada",epoch:7}});
    now+=10000;
    const after=reply(bank[0],"TimedOut");
    const cancelled=retained && source===consume;
    assert.equal(after.tag,cancelled?"Cancelled":"Reconciling");
    assert.equal(views.v1(after),cancelled?"Cancelled":"Pending");
    assert.deepEqual(claim().map(c=>c.kind),cancelled?[]:["Bank.bank_lookup"]);
    assert.deepEqual(queued(),[]);
  } finally { db.close(); }
}

test("an ignored approval is harmless, an enabled replay before the next read blocks the table",async t=>{
  for (const source of [split,retain,consume]) {
    const {file,plan}=build(t,source),p=await enforcedProgram(gamma,file);
    const jobs=[...tableJobs(plan,p)], payment=jobs.find(j=>j.state==="Paying");
    for (const job of jobs.filter(j=>j.state==="Checking"))
      assert.throws(()=>certifyTable(plan,p,job),/deferred Approve.*WaitingApproval/);
    if (source===consume)
      assert.throws(()=>certifyTable(plan,p,payment),/deferred Approve.*TimedOut.*Reconciling/);
    else assert.deepEqual(certifyTable(plan,p,payment).claim.fifo.possible,source===retain?["Approve"]:[]);
    for (const early of [true,false]) for (const reverse of [true,false]) exercise(p,early,reverse,source);
  }
});

test("missing handlers outside the row, stale clocks and disguised entries fail closed",async()=>{
  const plan=inductionPlan(gamma,payout),p=await enforcedProgram(gamma,payout);
  const job=[...tableJobs(plan,p)].find(j=>j.state==="Paying");
  for (const change of [
    b=>b.handlers.splice(b.handlers.findIndex(h=>h.event==="Approve"),1),
    b=>b.timers.pop(),
    b=>b.handlers[0].routes[0].entered=false
  ]) {
    const broken=structuredClone(plan);
    change(broken);
    assert.throws(()=>certifyTable(broken,p,job),/inventory/);
  }
});

for (const damage of ["extra approval","lost cancelled timer"])
  test("an altered SQLite history invalidates the whole report · "+damage,async t=>{
    const proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args){
      const result=dispatch.call(this,m,id,event,...args);
      if (event.kind==="Bank.bank_payout::Paid") {
        if (damage==="extra approval")
          this.db.prepare("INSERT INTO deferred_inbox(instance_id,event_json) VALUES(?,?)")
            .run(id,JSON.stringify({kind:"Approve",payload:{who:"Jin",sig:"extra",epoch:7}}));
        else this.db.exec("DELETE FROM timers WHERE status='Cancelled'");
      }
      return result;
    });
    const {plan,run}=build(t,original),r=await run();
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,damage==="extra approval"?/deferred input in SQLite/:/timer history/);
    assert.ok(r.rows.some(row=>row.proof));
    assert.ok(r.rows.every(row=>row.status==="open"));
    assert.deepEqual(checkedTables(r,plan.digest),[]);
  });
