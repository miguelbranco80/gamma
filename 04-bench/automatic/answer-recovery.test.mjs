import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { answerFields } from "../../compiler/bin/model/answer-replay.mjs";
import { recoveredAnswers } from "../../compiler/bin/model/answer-recovery.mjs";
import { answerExamples, answerMessage } from "../../compiler/bin/model/answer-text.mjs";
import { invoke,stripped } from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");

test("after a restart only the worker's own watch can supply evidence for completion",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-watch-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ["payout-v2","writer","protocol"]) {
    const base=name+".gamma";
    writeFileSync(join(dir,base),stripped("04-bench/exp4-payments/"+base));
  }
  const file=join(dir,"writer.gamma");
  const alone=await answerFields(gamma,file);
  assert.equal(alone.status,"conditional",alone.error);
  assert.equal(alone.traces.length,0);
  const p=invoke(dir,gamma,["review",file,"--recover","--out","proof"]);
  assert.equal(p.status,0,p.stderr+p.stdout);
  assert.match(p.stdout,/This example ran after a worker restart/);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const {currentAnswers:r,recovery:restarted,batchRecovery:batch}=e;
  assert.match(p.stdout,/Both tickets matched after 6 process kills/);
  assert.match(p.stdout,/Caller 2 waited on Storage.watch #3/);
  assert.equal(batch.status,"sampled",batch.error);
  assert.equal(batch.cases.length,6);
  assert.equal(batch.compiled,restarted.compiled);
  assert.deepEqual(batch.tickets.map(t=>t.writerWrites),[[1],[1]]);
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.recovery.status,"sampled",r.recovery.error);
  assert.equal(r.recovery.role,"writer");
  assert.ok(r.recovery.after>0 && r.recovery.compared>0);
  assert.equal(r.recovery.skipped,0);
  assert.ok(!r.gaps.some(g=>g.includes("need --recover")));
  const [complete]=r.rows.filter(x=>x.to==="Complete");
  const fields=complete.fields.filter(f=>f.comparison==="equal");
  assert.deepEqual(fields.map(f=>[f.request,f.answer]).sort(),
    [["item.payment.operation","operation"],["item.posting","posting"]]);
  const {recovery:position,call,answer}=r.traces[complete.witness];
  assert.equal(call.kind,"Storage.watch");
  assert.equal(call.payload.item.payment.operation,answer.operation);
  assert.equal(call.payload.item.posting,answer.posting);
  const {caseIndex,outcomeIndex,stepIndex}=position;
  const trace=restarted.cases[caseIndex].recovery.outcomes[outcomeIndex].trace;
  const step=trace[stepIndex];
  assert.equal(step.state,"Complete");
  assert.equal(step.instanceId,call.instanceId);
  assert.equal(step.machine,"Writer");
  assert.deepEqual(step.replyTo,{attemptId:call.attemptId,claimGen:call.claimGen});
  assert.deepEqual(step.answer,answer);
  const attempt=trace.find(t=>t.send===call.kind && t.instanceId===step.instanceId &&
    t.attemptId===call.attemptId && t.claimGen===call.claimGen);
  assert.deepEqual(attempt.payload,call.payload);

  function reject(why) {
    const trial=structuredClone(alone);
    assert.equal(recoveredAnswers(trial,restarted).status,"unverified");
    assert.match(trial.recovery.error,why);
    assert.deepEqual(trial.traces,[]);
    assert.equal(trial.status,"conditional");
  }
  step.replyTo.claimGen++;
  reject(/SQLite settlement/);
  step.replyTo.claimGen--;
  const stamp=restarted.compiled;
  restarted.compiled="0".repeat(64);
  reject(/recorded builds/);
  restarted.compiled=stamp;
  const original=step.answer.posting;
  step.answer.posting+="?";
  reject(/adapter answer/);
  // A consistent handoff but a claim that this mismatched receipt
  // completed the entry now contradicts the conditional source proof.
  attempt.reply.value.posting=step.answer.posting;
  const trial=structuredClone(alone);
  assert.equal(recoveredAnswers(trial,restarted).status,"disagreement",trial.recovery.error);
  assert.equal(trial.disagreement.request,"item.posting");
  assert.equal(trial.traces[trial.disagreement.trace].answer.posting,original+"?");
  assert.equal(trial.status,"disagreement");
});

test("scalar replies have a readable whole-value label",()=>{
  const result={status:"analyzed",rows:[{state:"Held",to:"Done",lines:[10],
    event:"Desk.find::Ready",witness:0,fields:[
      {request:"ticket",answer:"",comparison:"equal",examples:{equal:0}}]}]};
  assert.match(answerMessage(answerExamples(result)[0]),/ticket → reply value/);
});
