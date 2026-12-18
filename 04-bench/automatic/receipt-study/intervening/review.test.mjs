import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {inserted,result} from "../../../../compiler/bin/model/receipt-intervention-run.mjs";
import {interventionLines} from "../../../../compiler/bin/model/receipt-intervention-text.mjs";
import {anchor,checkedInterventions,confirmIntervention} from "../../../../compiler/bin/model/receipt-interventions.mjs";
import {checkedReceiptViews} from "../../../../compiler/bin/model/receipt-views.mjs";
import {RequestMismatch} from "../../../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma,rerunProof} from "../../choice-cases.mjs";
import {code,delayed,gallery} from "./sources.mjs";

async function review(t,source,status="analyzed") {
  const {file,dir}=fixture(t,source),out=join(dir,"review"),current=join(out,"current");
  const brief=execFileSync(gamma,["review",file,"--out",out,"--brief"],{timeout:180000,encoding:"utf8"});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const before=checkedReceiptViews(e,current);
  assert.deepEqual(before.map(x=>x.all),["equal","equal"]);
  const r=e.receiptInterventions;
  assert.equal(r.status,status,r.error??JSON.stringify(r.gaps));
  const saved=JSON.parse(JSON.stringify(e));
  const rows=checkedInterventions(saved,current);
  assert.deepEqual(rows.map(x=>x.q),status==="analyzed"?before.map(x=>x.q):[]);
  for (const row of rows) rerunProof(row,current,row.proof.expected);
  return {e:saved,rows,current,out,brief,text:interventionLines(saved,out).join("\n")};
}

test("one ordinary correction changes the public answer after timeout and owner loss",async t=>{
  const {e,rows,current,out,text,brief}=await review(t,code);
  assert.match(brief,/Without an intervening decision the views agree/);
  assert.match(brief,/One Recount .* changed v1.status from "Filed" to "Check"/);
  assert.match(brief,/requires Recount.batch = start.batch and Recount.pieces ≠ start.packed/);
  assert.match(brief,/direct v1.status of "Filed" forces "Check" on lookup/);
  assert.match(brief,/What the service stored remains unverified/);
  assert.match(text,/Filing · Studio.register::Filed vs Studio.find::Listed in Checking after timeout/);
  assert.match(text,/after owner loss/);
  assert.match(text,/changed v1.status from "Filed" to "Check"/);
  assert.match(text,/requires Recount.batch = start.batch and Recount.pieces ≠ start.packed/);
  assert.match(text,/If the direct reply shows v1.status = "Filed", those conditions force v1.status = "Check" after lookup/);
  for (const {runs,proposal,answer} of rows) {
    const trial=runs.edits[proposal.witness];
    assert.equal(result(runs.direct).v1.status,"Filed");
    assert.equal(result(runs.lookup).v1.status,"Filed");
    assert.equal(result(trial).v1.status,"Check");
    assert.equal(inserted(trial).state.value,2);
    assert.equal(answer.all,"open");
    assert.deepEqual(answer.needed.map(x=>[x.key,x.other,x.equal]),[
      ["input.batch","start.batch",true],["input.pieces","start.packed",false]]);
    assert.deepEqual(answer.forced,{path:"v1.status",before:"Filed",after:"Check"});
  }
  const second=rows[1],s=anchor(e,second.q);
  const trial=r=>r.runs.edits[r.proposal.witness];
  for (const change of [
    r=>trial(r).reboots=[],
    r=>trial(r).calls.at(-1).claimGen++,
    r=>trial(r).commits.at(-1).input.event.payload.rack="wrong",
    r=>inserted(trial(r)).attempts.at(-1).status="Settled",
    r=>inserted(trial(r)).state.value++,
    r=>inserted(trial(r)).input.event.payload.batch="wrong",
    r=>r.proposal.tests[0].control=r.proposal.witness,
    r=>r.proposal.target.before="wrong",
    r=>r.answer.forced.after="wrong",
    r=>r.answer.all="equal",
    r=>r.answer.needed[1].equal=true
  ]) {
    const altered=JSON.parse(JSON.stringify(second));
    change(altered);
    assert.throws(()=>confirmIntervention(s,altered,e.receiptViews.fields),RequestMismatch);
  }
  for (const change of [
    x=>x.receiptInterventions.rows[0].answer.needed.pop(),
    x=>x.receiptInterventions.rows[1].proof.expected[1]="unsat",
    x=>x.receiptViews.rows.pop(),
    x=>x.currentInduction.assignments.open++,
    x=>x.currentExecutions.program.ignoredEnforcements=1,
    x=>x.reopenedReceipts.samples[0].recovered.history.reboots=[]
  ]) {
    const changed=structuredClone(e);
    change(changed);
    assert.deepEqual(interventionLines(changed,out),[]);
  }
  for (const name of ["source-assignments","source-views","receipt-views-0","receipt-intervention-1"]) {
    const p=join(current,name+".smt2"),bytes=readFileSync(p);
    writeFileSync(p,"(check-sat)");
    assert.deepEqual(interventionLines(e,out),[]);
    writeFileSync(p,bytes);
  }
});

test("a one millisecond correction delay is discovered and necessary",async t=>{
  const {rows,text}=await review(t,delayed);
  assert.match(text,/after 1 ms changed v1.status/);
  assert.match(text,/Recount clock > loss clock/);
  for (const {answer,runs} of rows) {
    assert.equal(answer.needed.find(x=>x.later).later,true);
    assert.deepEqual(answer.forced,{path:"v1.status",before:"Filed",after:"Check"});
    assert.equal(runs.waitMs,1);
  }
});

test("same accounting adjustment, immutable receipt check, still equal",async t=>{
  const {rows}=await review(t,code.replace("confirms(s, batch, total)","confirms(s, batch, packed)"));
  for (const r of rows) {
    assert.equal(r.answer.all,"equal");
    assert.equal(r.proposal.witness,undefined);
    assert.ok(r.runs.edits.some(x=>inserted(x).state.value===2));
  }
});

test("withdrawal while waiting forces different public answers in another machine",async t=>{
  const {rows,text}=await review(t,gallery);
  assert.match(text,/Inserting Withdraw changed v1 from true to false/);
  assert.ok(rows.every(x=>x.answer.all==="different" && !x.proposal.tests.length));
});

test("a branch abandoning the read stays open even if the other branch preserves it",async t=>{
  const {e,text}=await review(t,code.replace("stay Checking(c.pieces)","enter Inspect"),"open");
  assert.equal(text,"");
  assert.equal(e.receiptInterventions.gaps.length,2);
  assert.ok(e.receiptInterventions.gaps.every(g=>g.error.includes("must stay")));
});
