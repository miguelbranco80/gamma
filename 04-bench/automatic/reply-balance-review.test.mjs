import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {replyBalanceLines} from "../../compiler/bin/model/reply-balance-text.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {desk,variants,excess} from "./headsets/cases.mjs";

function review(t,source) {
  const {dir,file}=fixture(t,source),out=join(dir,"review");
  assert.deepEqual(readdirSync(dir),["only.gamma"]);
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","review"]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  const e=report.evidence;
  assert.equal(e.currentExecutions.status,"sampled");
  assert.equal(e.currentInduction.replyBalances.status,"proved");
  const [sample]=e.currentExecutions.explored.induction.replyBalances;
  assert.ok(sample.updates.every(n=>n>0));
  assert.ok(run.stdout.trim().split("\n").every(s=>s.length<=128));
  assert.equal(brief(report).split("\n").slice(0,-1).join("\n"),run.stdout.trim().split("\n").slice(0,-1).join("\n"));
  return {file,out,text:run.stdout,e,sample};
}

test("one file shows both changes and the pending split, challenged against actual generated decisions",async t=>{
  const {file,out,text,e,sample}=review(t,desk);
  assert.match(text,/In Ready, the saved value equals start.stock plus these changes since launch. Range 0 to start.stock/);
  assert.match(text,/Locker.loan::Dispensed .* subtracts the reply value/);
  assert.match(text,/Locker.deposit::Received .* adds reply.count/);
  assert.match(text,/In Dispensing, the same balance is saved.free \+ saved.reserved/);
  assert.ok(sample.both>0);
  const full=replyBalanceLines(e,false,out).join("\n");
  assert.match(full,/In Returning, the balance is saved.before/);
  assert.match(full,/Observation ends on entry to Audit/);
  assert.match(full,/limit on total debits remain unproved/);
  for (const edit of [
    x=>x.changes[0].field="saved.reserved",
    x=>x.changes[1].field="saved.offered",
    x=>x.changes[0].sign=1,
    x=>x.carrier.Dispensing=["saved.free"],
    x=>x.carrier.Returning=[]
  ]) {
    const f=structuredClone(e.currentInduction);
    edit(f.replyBalances.rows[0]);
    assert.deepEqual(replyBalanceLines({...e,currentInduction:f},true,out),[]);
    const bad=await crosscheck(gamma,file,join(out,"current"),undefined,f);
    assert.equal(bad.status,"disagreement",bad.error);
    assert.equal(bad.disagreement.reason,"Execution refutes a reply balance");
    assert.equal(bad.disagreement.replayed,true);
  }
  const x=e.currentExecutions;
  x.program.digest="other";
  assert.deepEqual(replyBalanceLines(e,false,out),[]);
});

test("an answer can charge the quantity requested or leave the opening cap unproved",t=>{
  const asked=review(t,variants.asked);
  assert.match(asked.text,/Locker.loan::Dispensed .* subtracts saved.reserved/);
  const offered=review(t,variants.offered);
  assert.match(offered.text,/Locker.deposit::Received .* adds saved.offered/);
  const larger=review(t,desk.replace("r.units <= stock - n","r.units <= 32 - n"));
  assert.match(larger.text,/opening cap remains unproved/);
  assert.doesNotMatch(larger.text,/Range 0 to start.stock/);
});

test("a balance equation on committed steps cannot excuse a failing refinement",t=>{
  const {dir}=fixture(t,excess);
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","review"]);
  assert.equal(run.status,1);
  assert.match(run.stdout,/Refinement check failed for Units/);
  assert.doesNotMatch(run.stdout,/plus these changes since launch/);
  const report=JSON.parse(readFileSync(join(dir,"review","report.json")));
  assert.equal(report.status,"failed");
  const r=report.evidence.currentInduction.replyBalances;
  assert.equal(r.status,"proved");
  assert.equal(r.rows[0].capped,false);
});
