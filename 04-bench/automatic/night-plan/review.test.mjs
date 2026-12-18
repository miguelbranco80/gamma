import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../../compiler/bin/model/brief.mjs";
import {receiptRequirementLines} from "../../../compiler/bin/model/receipt-asymmetry-text.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {variants} from "./variants.mjs";

const programs=variants();
for (const [name,claim,changed] of [
  ["a","reply.sky.filter = start.target.filter","sky.filter"],
  ["e","reply.minutes > start.minimum","minutes"],
  ["f","(reply.autoGuide or reply.manualGuide)","autoGuide"]
]) test(name+" · the short review starts with the demonstrated requirement",t=>{
  const {dir,file}=fixture(t,programs[name]),out=join(dir,"report");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  const e=report.evidence;
  assert.equal(e.receiptAsymmetry?.status,"sampled",e.receiptAsymmetry?.error);
  const first=text.split("\n");
  assert.ok(first[1].includes("needs "+claim+" for Scheduled."),text);
  assert.ok(first[2].includes("Both reached Scheduled with "+changed+" = "),text);
  assert.ok(first[3].includes("Changing only "+changed+" changed only the direct answer"),text);
  assert.match(first[4],/Same receipt · v1 was "Contact the desk" directly and "Scheduled" after lookup/);
  assert.match(first[5],/Booking · Scheduler\.allot::Granted vs Scheduler\.retrieve::Located in Checking after timeout/);
  assert.match(first[6],/Proved .*v1 = "Scheduled" directly implies the same after lookup/);
  const views=e.receiptViews;
  assert.equal(views?.status,"analyzed",views?.error);
  assert.equal(views.rows.length,2);
  for (const row of views.rows) {
    assert.ok(row.matching>0 && row.matching<row.pairs);
    assert.deepEqual(row.implications.find(a=>a.value==="Scheduled"),
      {path:"v1",value:"Scheduled",directToLookup:true,lookupToDirect:false});
  }
  assert.doesNotMatch(text,/Changing only request|sent minutes 0, got 1/);
  if (name==="e") assert.match(text,/start.minimum = 1\. Both reached Scheduled with minutes = 2\./);
  if (name==="f") assert.match(text,/reply.manualGuide = false/);
  assert.ok(first.slice(1).every(x=>x.length<=128));
  assert.equal(brief(report,out),text.trim());
  const full=receiptRequirementLines(e,out);
  assert.ok(full.some(x=>x.includes("TimedOut")));
  assert.ok(full.some(x=>x.includes("UncertainCrash")));
  const path=join(out,"current","induction.smt2"),bytes=readFileSync(path);
  writeFileSync(path,"(check-sat)");
  assert.deepEqual(receiptRequirementLines(e,out),[]);
  writeFileSync(path,bytes);
  for (const damage of [
    x=>x.currentExecutions.program.ignoredEnforcements=1,
    x=>x.currentExecutions.program.digest="other",
    x=>x.receiptAsymmetry.rows[0].sample.control.field.before="other"
  ]) {
    const bad=structuredClone(e);
    damage(bad);
    assert.deepEqual(receiptRequirementLines(bad,out,true),[]);
  }
});
