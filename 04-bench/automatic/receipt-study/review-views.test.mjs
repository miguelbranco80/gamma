import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {checkedReceiptViews,receiptViews} from "../../../compiler/bin/model/receipt-views.mjs";
import {receiptViewLines,receiptViewHint} from "../../../compiler/bin/model/receipt-views-text.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {program} from "./all-pairs.mjs";

function review(t,src) {
  const {dir,file}=fixture(t,src),out=join(dir,"out"),current=join(out,"current");
  const text=execFileSync(gamma,["review",file,"--out",out,"--brief"],{encoding:"utf8",timeout:120000});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const r=e.receiptViews;
  assert.equal(r?.status,"analyzed",r?.error);
  const rows=checkedReceiptViews(e,current);
  assert.deepEqual(rows.map(x=>x.q.loss),["Gate.release::TimedOut","Gate.release::UncertainCrash"]);
  for (const row of rows) {
    const z=execFileSync("z3",[join(current,row.proof.file)],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(z,row.proof.expected);
  }
  return {e,rows,file,out,current,text};
}

test("even without an agreeing example the reviewer can prove opposite public answers",async t=>{
  const {e,rows,file,out,current,text}=review(t,program(10,5));
  assert.match(text,/Gate.release::Done and Gate.check::Seen always differ after timeout/);
  assert.match(text,/Same receipt · v1 was/);
  assert.ok(rows.every(r=>r.all==="different" && r.matching===0 && !r.implications.length));
  assert.ok(receiptViewLines(e,out).some(s=>s.includes("cannot all agree")));
  for (const damage of [
    x=>x.receiptViews.rows[0].all="equal",
    x=>x.receiptViews.rows[1].proof.expected[1]="unsat",
    x=>x.receiptPaths.samples[0].recovered.ending.views.v1="Open",
    x=>x.reopenedReceipts.samples[0].recovered.history.reboots=[],
    x=>x.currentInduction.viewProjection.rows.pop(),
    x=>x.currentExecutions.program.ignoredEnforcements=1,
    x=>x.currentExecutions.program.digest="different",
    x=>x.currentInduction.assignments.open++
  ]) {
    const changed=structuredClone(e);
    damage(changed);
    assert.deepEqual(receiptViewLines(changed,out),[]);
    assert.equal(receiptViewHint(changed,out),undefined);
  }
  for (const name of ["source-views.smt2","source-guards.smt2","receipt-views-1.smt2"]) {
    const p=join(current,name),bytes=readFileSync(p);
    writeFileSync(p,"(check-sat)");
    assert.deepEqual(checkedReceiptViews(e,current),[]);
    writeFileSync(p,bytes);
  }
  const s=e.receiptPaths.samples[0];
  s.recovered.ending.views.v1=s.direct.ending.views.v1;
  const again=await receiptViews(gamma,file,e);
  assert.equal(again.status,"disagreement",again.error);
});

test("opposite terminal tags with the same sign have a proved common view",t=>{
  const code=program(10,5).replace('Open => "Open"','Open => "Closed"');
  const {e,rows,out,text}=review(t,code);
  assert.ok(rows.every(r=>r.all==="equal" && r.pairs===r.matching));
  assert.ok(e.receiptPaths.samples.every(s=>!s.sameTerminal));
  assert.ok(receiptViewLines(e,out).some(s=>s.includes("All public views agree")));
  assert.doesNotMatch(text,/always differ after/);
});
