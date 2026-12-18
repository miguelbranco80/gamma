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
  assert.match(text,/Sending · Gate\.release::Done vs Gate\.check::Seen in Looking after timeout\. Same state, inputs and receipt\.\n  Proved · .*the public views cannot all agree\./);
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
  assert.doesNotMatch(text,/cannot all agree/);
});

test("a timeout implication can fail after owner loss on exactly the same receipt",t=>{
  const lookup="send Gate.check(code, timeout: 1s) enter ";
  const code=program(8,14)
    .replace("Sending Looking terminal","Sending Looking Alternate terminal")
    .replace("Sending | Looking =>","Sending | Looking | Alternate =>")
    .replace("on Gate.release::{TimedOut | UncertainCrash} => { "+lookup+"Looking }",
      "on Gate.release::TimedOut => { "+lookup+"Looking }\n    on Gate.release::UncertainCrash => { "+lookup+"Alternate }")
    .replace("  state Looking {",`  state Alternate {
    on Gate.check::Seen(r) => enter Closed
    on Gate.check::TimedOut => enter Closed
  }
  state Looking {`);
  const {e,rows,out,text}=review(t,code);
  const firstOpen=(h,loss)=>[...h.samples,...e.receiptAsymmetry.rows
    .filter(x=>x.loss===loss).flatMap(x=>[x.sample,x.sample.control])]
    .find(x=>x.direct.ending.views.v1==="Open");
  const timeout=firstOpen(e.receiptPaths,"TimedOut"),reopen=firstOpen(e.reopenedReceipts,"UncertainCrash");
  for (const s of [timeout,reopen]) {
    assert.deepEqual(s.direct.history.inputs[0].event.payload,{left:true,right:true});
    assert.deepEqual(s.recovered.history.inputs[1].event.payload,{left:true,right:true});
  }
  assert.equal(timeout.recovered.ending.views.v1,"Open");
  assert.equal(reopen.recovered.ending.views.v1,"Closed");
  assert.equal(reopen.recovered.history.reboots.length,1);
  assert.deepEqual(rows.map(x=>x.q.checking),["Looking","Alternate"]);
  const lines=receiptViewHint(e,out);
  assert.ok(text.includes(lines.join("\n  ")));
  assert.match(lines[0],/^Sending · Gate\.release::Done vs Gate\.check::Seen in Looking after timeout\./);
  assert.match(lines[1],/without intervening decisions, v1 = "Open" directly implies the same after lookup\./);
  assert.ok(text.trim().split("\n").every(s=>s.length<=128));
});
