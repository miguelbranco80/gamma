// A reply can name the right operation and the wrong item or receipt.
// Only the projected decision changes in the negative controls below.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {copyFileSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {checkLocalReplies as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {CoverageError,checkDecisions} from "../../compiler/bin/model/decision-coverage.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const app=join(import.meta.dirname,"../exp4-payments");
const writer=join(app,"writer.gamma"),indexer=resolve(app,"../exp5-publish/indexer.gamma");
const raw=file=>JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
const confirmed=p=>p.handlers.find(h=>h.event==="Storage.watch::Confirmed");
const call="reply Ledger.record(s.head, receipt)";

function edit(t,text) {
  const {dir,file}=fixture(t,readFileSync(writer,"utf8").replace(call,text));
  copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
  return raw(file);
}

test("each answer for the head and the last item carries its own checked receipt",t=>{
  for (const [file,count] of [[writer,20],[indexer,22]]) {
    const {dir}=fixture(t,"");
    const result=inductionPlan(gamma,file,undefined,{guardOut:dir});
    const r=result.localReplyValues;
    assert.deepEqual([r.fields,r.checked,r.inactive,r.open,r.unlisted],[count,count,0,0,0]);
    assert.equal(r.proof.file,"source-local-replies.smt2");
    rerunProof(r,dir,["sat","sat","unsat"]);
    const p=raw(file);
    const h=p.handlers.find(h=>h.routes.some(x=>x.localAnswers));
    const [one,two]=h.routes;
    assert.deepEqual([one.sends.length,two.sends.length],[1,0]);
    assert.deepEqual(r.rows[0].groups.map(g=>g.slots[0].exit),[1,2]);
    if (file===writer) {
      one.localAnswers[0].subject["subject.payment.operation"]=h.vars["saved.tail.#Some.payment.operation"];
      assert.throws(()=>compare(p),/reply #1.*subject\.payment\.operation/);
    } else {
      two.localAnswers[0].answer["answer.revision"]=h.vars["input.previous"];
      assert.throws(()=>compare(p),/reply #1.*answer\.revision/);
    }
  }
});

test("type and destination coverage alone misses a changed receipt",()=>{
  const p=raw(writer),h=confirmed(p),r=h.routes[1];
  r.localAnswers[0].answer["answer.entry"]=h.vars["input.posting"];
  checkDecisions(p);
  h.domain=h.valid=r.when="false";
  assert.throws(()=>compare(p),/Ledger\.record reply #1.*answer\.entry/);
});

test("source order, site, count and subject inventory are checked independently",()=>{
  for (const change of [
    (a,r)=>r.localAnswers.pop(),
    (a,r)=>r.localAnswers.push(a),
    a=>a.before++,
    a=>a.line++,
    a=>a.operation="Other.record",
    a=>a.subject["subject.extra"]="0",
    a=>delete a.answer,
  ]) {
    const p=raw(writer),r=confirmed(p).routes[0];
    change(r.localAnswers[0],r);
    assert.throws(()=>compare(p),CoverageError);
  }
  const p=raw(writer);
  delete confirmed(p).routes[0].localAnswers[0].answer["answer.entry"];
  const result=compare(p);
  assert.deepEqual([result.checked,result.open],[19,1]);
});

test("two replies on one line are distinct even with the same subject",t=>{
  const p=edit(t,call+" reply Ledger.record(s.head, receipt with {entry: receipt.operation})");
  const h=confirmed(p),answers=h.routes[0].localAnswers;
  assert.equal(answers[0].line,answers[1].line);
  assert.equal(compare(p).checked,40);
  answers[1].answer["answer.entry"]=answers[0].answer["answer.entry"];
  assert.throws(()=>compare(p),/reply #2.*answer\.entry/);
});

test("a reply under a borrow needs the right arm and a live payload",t=>{
  const p=edit(t,"if let Some(other) = s.tail { reply Ledger.record(other, receipt) } else { "+call+" }");
  const h=confirmed(p),r=h.routes[0];
  const result=compare(p);
  assert.deepEqual([result.checked,result.inactive,result.open],[20,20,0]);
  r.localAnswers[1].answer["answer.entry"]="0";
  assert.equal(compare(p).checked,20);
  r.localReplies.reverse();
  assert.throws(()=>compare(p),/reply #1.*presence/);
});

test("an event projection disagreement stops single-file review",t=>{
  const {dir}=fixture(t,"");
  const bad=join(dir,"changed.mjs");
  writeFileSync(bad,`#!/usr/bin/env node
import {spawnSync} from "node:child_process";
const args=process.argv.slice(2);
const r=spawnSync(${JSON.stringify(gamma)},args,{encoding:"utf8",maxBuffer:16<<20});
if (["__induction-plan","__core-plan"].includes(args[0])) {
  const whole=JSON.parse(r.stdout),p=whole.plan ?? whole;
  const h=p.handlers.find(h=>h.event==="Storage.watch::Confirmed");
  h.routes[0].localAnswers[0].answer["answer.entry"]=h.vars["input.operation"];
  r.stdout=JSON.stringify(whole);
}
process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
process.exitCode=r.status;
`,{mode:0o755});
  assert.throws(()=>inductionPlan(bad,writer),CoverageError);
  const cli=resolve(import.meta.dirname,"../../compiler/bin/review.mjs");
  const r=spawnSync(process.execPath,[cli,bad,writer,"--json"],{encoding:"utf8",maxBuffer:16<<20});
  assert.equal(r.status,1,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.status,"failed",report.error);
  assert.match(report.error,/Solver values disagree.*Ledger\.record.*answer\.entry/);
  assert.equal(report.evidence.core.completed,undefined);
  assert.ok(report.evidence.core.subjects.every(s=>s.questions.every(q=>q.status!=="proved")));
});
