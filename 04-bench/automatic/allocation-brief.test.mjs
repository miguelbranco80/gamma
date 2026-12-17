import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {allocationBrief} from "../../compiler/bin/model/allocation-brief.mjs";
import {publishTests} from "../../compiler/bin/model/allocation-context.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const radio=programs(read("../exp13-radio/original.gamma"));
const workshop=read("../exp14-split/workshop.gamma");

function review(t,source) {
  const {dir,file}=fixture(t,source), out=join(dir,"report");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000}).trimEnd();
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  const digest=r.evidence.currentInduction.digest, table=decisionLines(r);
  assert.equal(r.status,"analyzed");
  assert.equal(brief(r,out),text);
  assert.ok(text.split("\n").length<=14 && text.split("\n").every(x=>x.length<=128),text);
  assert.ok(table.every(line=>line.length<=128));
  return {r,text,digest,table:table.join("\n")};
}

test("follow the saved records through the publication guard, integer choice and both views",t=>{
  const {r,text,digest,table}=review(t,radio[0].source);
  assert.match(text,/start.slot 20\.\.3600 · sheet \(revision ≥ 1, seconds 12\.\.1200, intro\/outro 0\.\.10\) · Publish inputs ≥ 1/);
  assert.match(text,/status = "Open", each saved revision \(initially 0\), first\/second\/drift = 0/);
  assert.match(text,/SetOpener → opener, SetFeature → feature, SetCloser → closer/);
  assert.match(text,/higher revision. On a tie, keep the saved record/);
  assert.match(text,/Publish → Published if closer, feature, opener each match the saved revision. Otherwise unchanged/);
  assert.match(text,/Proved · target for first \+ second/);
  assert.match(text,/0 ≤ first ≤ min\(saved.opener.outro, saved.feature.intro\)/);
  assert.match(text,/0 ≤ second ≤ min\(saved.feature.outro, saved.closer.intro\)/);
  assert.match(text,/first \+ second ≤ saved.feature.seconds − 2.*smallest gap.*larger first/);
  assert.match(text,/drift = target − \(first \+ second\).*0 → "Ready"/);
  assert.match(text,/only saved.closer.outro or saved.opener.intro preserves/);
  assert.match(text,/Published locks the displayed result/);
  assert.match(table,/Proved for all competing integer pairs\.\n +0 ≤ next.first ≤/);
  assert.match(table,/next.drift determines next.status.*0 → "Ready"/);
  assert.match(table,/terminal result for 14 of 16 fields/);
  assert.ok(allocationBrief(r,digest).length);
  assert.deepEqual(allocationBrief(r,digest+"0"),[]);
  assert.deepEqual(allocationBrief({...r,files:["before","candidate"]},digest),[]);
  const blocked=brief({...r,error:"Check did not finish"});
  assert.match(blocked,/Check did not finish/);
  assert.doesNotMatch(blocked,/Published locks/);
  for (const edit of [
    e=>e.recovery={}, e=>e.currentExecutions.program.ignoredEnforcements++,
    e=>e.currentInduction.status="open", e=>delete e.startRules, e=>delete e.finalReads,
    e=>e.finalReads.replay.samples.pop(),
    e=>e.startRules.claim.cells[0].values[2].value.literal++,
    e=>e.callerActions.claim.callers.pop(), e=>e.eventCoverage.totals.alarms++,
    e=>e.inputRanges.rows.at(-1).intervals[0][0]--, e=>e.readSafety.versions[0].arms.pop(),
    e=>e.eventRules.direct[0].claim.cells[0].calculation.record.tree.test[0]=">=",
    e=>e.eventRules.rows[0].examples.pop(), e=>e.eventRules.rows[0].claim.cells.find(x=>x.terminal).split.order="first",
    e=>delete e.eventRules.rows[0].proof,
  ]) {
    const copy=structuredClone(r);
    edit(copy.evidence);
    assert.deepEqual(allocationBrief(copy,digest),[],String(edit));
    assert.doesNotMatch(brief(copy),/Published locks/);
  }
});

test("the distance on one real publication can disagree with a proved optimal allocation",t=>{
  const {text,table}=review(t,radio.find(x=>x.id==="m01").source);
  assert.match(text,/SQLite example .*next.drift = .+Compare with target − total = /);
  assert.doesNotMatch(text,/drift = target − /);
  assert.match(table,/SQLite example .*next.drift = /);
});

test("the missing total cap is visible even when all displayed inequalities hold",t=>{
  const {text,table}=review(t,applyEdit(workshop,edits.find(x=>x[0]==="ignore-kits")));
  assert.match(text,/start \(windowSeats\/aisleSeats 0\.\.6, kits 0\.\.12\)/);
  assert.match(text,/No separate total cap/);
  assert.match(text,/only start.kits preserves the result/);
  assert.match(table,/No separate total cap in this comparison/);
});

test("an open view which can show a nonzero amount prevents the combined summary",t=>{
  const {r,text,digest}=review(t,workshop.replace("window: 0, aisle: 0","window: 1, aisle: 0"));
  assert.ok(r.evidence.eventRules.direct.some(x=>x.claim.cells.some(c=>c.split)));
  assert.deepEqual(allocationBrief(r,digest),[]);
  assert.doesNotMatch(text,/Closed locks/);
});

test("only normalize the complete success condition paired with its complement",()=>{
  const term=(op,k)=>[op,["field","input."+k,"number"],["field","saved."+k+".revision","number"]];
  const guard=x=>({rule:[x]});
  const equal=["and",term("=","b"),term("=","a")];
  const different=["or",term("distinct","a"),term("distinct","b")];
  const expected=["a","b"].map(k=>({left:"input."+k,right:"saved."+k+".revision",type:"number",op:"=="}));
  assert.deepEqual(publishTests(guard(equal),guard(["not",equal])),expected);
  assert.deepEqual(publishTests(guard(["not",different]),guard(different)),expected);
  const stale=["and",term("=","a"),term("<=","b")];
  assert.equal(publishTests(guard(stale),guard(["not",stale]))[1].op,"<=");
  assert.equal(publishTests(guard(equal),guard(["not",stale])),undefined);
  for (const wrong of [["or",...equal.slice(1)],["not",equal],["or",term("distinct","a"),term("=","b")]])
    assert.equal(publishTests(guard(wrong),guard(["not",wrong])),undefined);
});
