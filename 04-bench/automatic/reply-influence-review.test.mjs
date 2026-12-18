import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readdirSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import test from "node:test";
import {directionLines} from "../../compiler/bin/model/request-direction-review.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {readInfluenceReview,reviewInfluence} from "../../compiler/bin/model/reply-influence-review.mjs";
import {briefInfluence,influenceDetails} from "../../compiler/bin/model/reply-influence-text.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

function review(t,name,oldText,replacement) {
  const source=readFileSync(resolve(import.meta.dirname,"../auto-holdout",name+".gamma"),"utf8");
  assert.ok(source.includes(oldText));
  assert.doesNotMatch(source,/^\s*contract\b/m);
  const {dir,file}=fixture(t,source.replace(oldText,replacement));
  assert.deepEqual(readdirSync(dir),["only.gamma"]);
  const out=join(dir,"report");
  const text=execFileSync(gamma,["review","only.gamma","--brief","--out","report"],
    {cwd:dir,encoding:"utf8",timeout:120000});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  const e=report.evidence;
  assert.equal(report.status,"analyzed");
  assert.equal(e.replyInfluence?.status,"analyzed",e.replyInfluence?.error);
  assert.equal(readInfluenceReview(e,out).length,e.requestEchoes.rows.length);
  assert.ok(text.trim().split("\n").every(x=>x.length<=128));
  assert.equal(brief(report).split("\n").slice(0,-1).join("\n"),text.trim().split("\n").slice(0,-1).join("\n"));
  return {text,e,out,file,details:influenceDetails(e,out).join("\n")};
}

test("a single file shows the later handoff and labels the hypothetical answer",async t=>{
  const {e,out,text,details,file}=review(t,"field/pickup/app","slot.station == station && ","");
  assert.match(text,/Only Directory\.locate::Assigned\.station changed\. Scan sent Locker\.release\.slot\.station/);
  assert.match(text,/Same simulated Locker.release::Released reply · v1.label "Opened" → "Ask staff"/);
  assert.doesNotMatch(text,/sent station .*got /);
  assert.match(details,/Only slot\.station differed\. The views still agreed/);
  assert.match(details,/Whether a step queues Locker\.release cannot change/);
  const hidden=bad=>{
    assert.deepEqual(readInfluenceReview(bad,out),[]);
    assert.equal(briefInfluence(bad,out),undefined);
    assert.match(influenceDetails(bad,out).join(" "),/remain open/);
  };
  for (const damage of [
    x=>x.currentExecutions.program.digest="another",
    x=>x.currentInduction.digest="another",
    x=>x.currentInduction.guards.checked--,
    x=>x.currentInduction.assignments.open++,
    x=>x.currentInduction.viewProjection.noResult++,
    x=>x.replyCoverage.answers.pop(),
    x=>x.requestEchoes.rows[0].route++,
    x=>x.replyInfluence.analysis.rows.pop(),
    x=>x.replyInfluence.analysis.proof.expected.pop(),
    x=>x.replyInfluence.examples.results[0].line++,
    x=>x.replyInfluence.examples.results[0].writes[1].payload.slot.station="other",
    x=>x.replyInfluence.examples.results[0].shared.views.reverse(),
  ]) {
    const bad=structuredClone(e);
    damage(bad);
    hidden(bad);
  }
  const missing=await reviewInfluence(gamma,file,{...e,replyCoverage:undefined},join(out,"current"));
  assert.equal(missing.status,"unverified");
  assert.match(missing.error,/Missing checked/);
  for (const name of ["request-echoes","reply-influence"]) {
    const path=join(out,"current",name+".smt2"),bytes=readFileSync(path);
    writeFileSync(path,"(check-sat)");
    hidden(e);
    writeFileSync(path,bytes);
  }
  // Remove an actual handler from the independent source inventory.
  const compiler=join(out,"missing.cjs");
  writeFileSync(compiler,"#!/usr/bin/env node\nconst plan=JSON.parse(require('node:child_process').execFileSync("+
    JSON.stringify(gamma)+",process.argv.slice(2)));\nplan.coverage.pop();\nconsole.log(JSON.stringify(plan));\n",{mode:0o755});
  const drift=await reviewInfluence(compiler,file,e);
  assert.equal(drift.status,"disagreement");
  assert.match(drift.error,/Decision coverage mismatch/);
  hidden({...e,replyInfluence:drift});
});

test("the short finding separates a changed body from a skipped booking",t=>{
  const {text,details,e,out}=review(t,"dispatch/dispatch","q.run == round.run","q.run.artwork == round.run.artwork");
  assert.match(text,/Only Press\.quote\.\w+::Offered\.run\.copies changed\. Select sent Press\.book\.quote\.run\.copies 1 → 2/);
  assert.match(text,/views agree if both runs commit on the same later inputs and clocks/);
  assert.match(details,/Select reached Press\.book only for/);
  assert.match(details,/If both queue Press\.book on a matching step, quote\.run\.artwork must agree/);
  assert.match(details,/Only quote\.run\.copies differed/);
  assert.equal(e.requestDirections?.status,"analyzed",e.requestDirections?.error);
  assert.match(text,/With saved\.run\.copies = 2, the adapter received Press\.book\.quote\.run\.copies = 1, 2 or 3\./);
  const lines=directionLines(e,out).join("\n");
  assert.match(lines,/0 → 0, 1 → 1, 2 → 2, 3 → 3, 9007199254740991 → 9007199254740991/);
  assert.match(lines,/both limits were reached/);
  for (const damage of [
    x=>x.currentInduction.guards.checked--,
    x=>x.requestRecords.rows.pop(),
    x=>x.requestRecords.induction="different",
    x=>x.replyInfluence.examples.results[0].line++,
    x=>x.requestDirections.analysis.rows[0].bounds.upper="0",
    x=>x.requestDirections.trials.groups[0].samples[0].offer=77
  ]) {
    const bad=structuredClone(e);
    damage(bad);
    assert.deepEqual(directionLines(bad,out),[]);
    assert.deepEqual(directionLines(bad,out,true),[]);
  }
  for (const name of ["request-direction","reply-influence","request-echoes"]) {
    const path=join(out,"current",name+".smt2"),bytes=readFileSync(path);
    writeFileSync(path,"(check-sat)");
    assert.deepEqual(directionLines(e,out),[]);
    writeFileSync(path,bytes);
  }
  assert.equal(directionLines(e,out).join("\n"),lines);
});

test("a conditional exclusion comes from a certificate, never an empty replay list",t=>{
  const {text,e,out}=review(t,"supply/app","stock.depot != order.origin","stock.depot == order.destination");
  assert.match(text,/changing only depot cannot change later queued writes or views/);
  assert.match(text,/Both runs must take this exit and commit on the same later inputs and clocks/);
  assert.equal(e.replyInfluence.examples.results.length,0);
  const {proof}=e.replyInfluence.analysis;
  const answers=execFileSync("z3",[join(out,"current",proof.file)],{encoding:"utf8"});
  assert.deepEqual(answers.trim().split(/\s+/),proof.expected);
  proof.expected.pop();
  assert.equal(briefInfluence(e,out),undefined);
});
