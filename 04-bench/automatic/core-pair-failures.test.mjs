import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { review } from "../../compiler/bin/core/review.mjs";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");
const writer = join(app,"writer.gamma"), task = join(app,"payout-v2.gamma");

function change(t,path,before,after) {
  const code = readFileSync(path,"utf8");
  assert.equal(code.split(before).length,2);
  const {dir,file} = fixture(t,code.replace(before,after));
  copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
  return {file,out:join(dir,"report")};
}

function failure(report,role,out) {
  assert.equal(report.completed,true,JSON.stringify(report.failures));
  assert.equal(report.status,"unverified");
  const worker = report.subjects.find(s=>s.role === "worker");
  const unit = report.subjects.find(s=>s.role === role);
  const [fault] = unit.pairedFailures;
  const row = unit.questions.find(q=>q.id === fault.site);
  assert.equal(row.symbolic,"possible");
  assert.equal(row.status,"refuted");
  assert.equal(row.executions[0].event,fault.event);
  assert.equal(row.executions[0].attribution,"site");
  assert.ok(report.failures.some(f=>f.reason.includes("division by zero")));
  const trace = worker.traces[fault.trace];
  assert.equal(trace.failed,role);
  const log = JSON.parse(readFileSync(join(out,report.subjects[0] === worker ? "" : "peer",trace.file)));
  const last = log.steps.at(-1);
  assert.equal(log.reopened,true);
  assert.equal(last.rolledBack,true);
  assert.equal(last.refusal,undefined);
  assert.equal(last.failed.owner,role);
  assert.equal(last.failed.delivery.attemptId,log.observed.transport.rows.at(-1).attemptId);
  assert.equal(log.observed.transport.rows.at(-1).status,"Dispatched");
  assert.equal(log.queue.at(-2).phase,"rollback");
  assert.deepEqual(log.queue.at(-3).tickets,log.queue.at(-1).tickets);
  return {log,last,worker,fault};
}

test("a failing worker calculation can preserve one publication and abort the second",async t=>{
  const {file,out} = change(t,writer,"None => enter Complete",
    "None => { let rate = 100 / (s.head.payment.gross - s.head.payment.gross) enter Complete }");
  const r = await review(gamma,file,{peer:task,out,required:["batch/subject"],
    temporal:true,joint:true,monotone:true,lean:true});
  const {log,last,fault} = failure(r,"worker",out);
  assert.equal(last.proposal,undefined);
  assert.equal(fault.event,"Storage.watch::Confirmed");
  assert.equal(fault.decision,4);
  assert.equal(log.published,1);
  assert.deepEqual(log.waiting,[log.callers[1].id]);
  assert.equal(log.callers[0].state.value.tag,"Paid");
  assert.equal(log.callers[1].state.tag,"Recording");
  const instance = r.kernel.queues.find(q=>q.trace === fault.trace);
  assert.equal(instance.published,1);
  assert.equal(instance.rollbacks,1);
  const match = r.joint.histories.find(h=>h.trace === fault.trace);
  assert.equal(match.status,"matched");
  assert.equal(match.rollbacks,1);
});

test("a nested failure belongs to the first caller even though the worker made a proposal",async t=>{
  const {file,out} = change(t,task,"return Paid(receipt)",
    "return if gross / (gross - gross) == 1 { Cancelled } else { Paid(receipt) }");
  const options = {peer:writer,required:["peer/batch/subject"]};
  const r = await review(gamma,file,{...options,out});
  const {fault,worker,log,last} = failure(r,"task",out);
  assert.equal(worker.pairedFailures,undefined);
  assert.equal(fault.caller,1);
  assert.equal(fault.event,"Ledger.record::Recorded");
  assert.equal(fault.from,"Recording");
  assert.deepEqual(last.proposal.value,last.failed.attempt.event.payload);
  assert.equal(log.published,0);
  assert.equal(log.waiting.length,2);
  assert.equal((await recheck(gamma,file,{...options,recheck:out})).recheck.status,"reproduced");
});
