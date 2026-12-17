// The reader sees the condition and its consequences together. Each
// example first goes through the real CLI with the program alone.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {callerActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {readBlock} from "../../compiler/bin/model/reply-blocks.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {trace} from "../tint/bench.mjs";
import {cases} from "../tint/cases.mjs";

const read=f=>readFileSync(join(import.meta.dirname,"../tint",f),"utf8");
const app=read("tint.gamma");
function edit(id) {
  const {from,to}=JSON.parse(read("edits.json")).find(x=>x.id===id);
  return app.replace(from,to);
}

function review(t,source) {
  const {file,dir}=fixture(t,source), out=join(dir,"report");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
  const r=JSON.parse(readFileSync(join(out,"report.json"))), e=r.evidence, digest=e.currentInduction.digest;
  const block=readBlock(e,digest);
  assert.equal(text,brief(r,out)+"\n");
  assert(text.trim().split("\n").length<=11);
  assert(text.split("\n").every(line=>line.length<=128));
  assert.deepEqual(readBlock(e,"old"),[]);
  return {r,e,digest,text,block,dir,file};
}

test("the caller and complete meter rule agree on the threshold with the running board",async t=>{
  for (const [source,test,stage] of [
    [app,"≤ start.tolerance → SignOff","Sign off"],
    [edit("26e903a7429a"),"< start.tolerance → SignOff","Retint"],
    [edit("388e4d3ec140"),"> start.tolerance → Retint","Sign off"],
  ]) {
    const {r,text,block,dir,file}=review(t,source);
    assert.equal(block.length,3);
    assert(text.includes(block.map(s=>"  "+s).join("\n")),text);
    assert.match(block[0],/Missing\/TimedOut → Retry "Try again". For Measured/);
    assert.match(block[1],/^If not input.calibrated or input.batch ≠ start.batch or input.chip ≠ saved → Retry "Try again"./);
    assert(block[2].includes("max(input.daylight, input.shop) "+test),text);
    const parts=["through 300","Scan · timeout",block[0],"SignOff + Release","Discard ·","v1.worst =","assume commits"];
    let i=-1;
    for (const part of parts) { assert(text.indexOf(part)>i,text); i=text.indexOf(part); }
    const {bindings}=await compile(gamma,file);
    const board=await trace(bindings,join(dir,"board.db"),cases.counter);
    assert(board.some(s=>s.board?.[0]===stage && s.board[2]===42),JSON.stringify(board));
    const x=structuredClone(r);
    x.evidence.recovery={status:"sampled",crashes:1,redeliveries:2,programRepeats:[],cases:[]};
    const after=brief(x);
    assert.match(after,/Restart tests/);
    for (const part of parts) assert(after.includes(part),after);
    assert(after.split("\n").length<=12);
  }
});

test("preserve concrete discrepancies and withhold a stale, oversized or partial table",t=>{
  const {r,text,e,digest,block}=review(t,edit("b2a91ce6c02c"));
  assert.match(text,/skip \[shop\]/);
  assert.match(text,/If not \(input.batch = start.batch and input.chip = saved and input.calibrated = true\)/);
  assert.match(text,/Else if input.daylight ≤ start.tolerance/);
  assert.equal(block.length,3);
  for (const change of [
    e=>e.replyTables.rows[0].claim.entries.pop(),
    e=>e.replyTables.rows[0].samples.pop(),
    e=>e.replyTables.rows[0].claim.entries[0].cells[0].state="Retry",
    e=>e.callerActions.samples.pop(),
    e=>e.callerActions.claim.rows[0].to="Wrong",
  ]) {
    const copy=structuredClone(r);
    change(copy.evidence);
    assert.deepEqual(readBlock(copy.evidence,digest),[]);
    assert(!brief(copy).includes(block[0]));
  }
  const clamped=structuredClone(r);
  for (const tag of ["recovery","batchRecovery","receiptPaths","reopenedReceipts","afterRead","retryHandoffs"])
    clamped.evidence[tag]={status:"unverified",error:tag+" unavailable"};
  const shorter=brief(clamped);
  assert(block.every(s=>!shorter.includes(s)),shorter);
  const wide=review(t,app.replace('stage: "Try again"','stage: "'+"s".repeat(135)+'"'));
  assert.deepEqual(wide.block,[]);
  assert(!wide.text.includes("For Measured"));
  assert.equal(e.replyTables.rows[0].status,"proved");
});

test("a meter example can reach a rare caller state, but a damaged example contributes nothing",async t=>{
  const {e,file,digest}=review(t,edit("b2a91ce6c02c"));
  const plan=inductionPlan(gamma,file,digest);
  const run=tables=>callerActions(gamma,file,digest,plan,e.eventRules,undefined,tables);
  const read=r=>r.claim.rows.find(x=>x.state==="Retint" && x.event==="Scan").read;
  const verified=await run(e.replyTables);
  const {example}=read(verified);
  assert.equal(read(verified).status,"proved");
  assert.equal(example.prior.tag,"Retint");
  assert.equal(example.request.kind,"Meter.read");
  assert(example.inputs[2].event.payload.daylight>example.context.tolerance);
  const stale=structuredClone(e.replyTables);
  const sample=stale.rows[0].samples.find(s=>s.state==="Retint");
  sample.trace.at(-1).event.payload.daylight=0;
  const without=await run(undefined);
  const damaged=await run(stale);
  assert.deepEqual(damaged.samples,without.samples);
  assert.deepEqual(read(damaged),read(without));
});
