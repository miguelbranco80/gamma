import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { answerFields, observeAnswer } from "../../compiler/bin/model/answer-replay.mjs";
import { answerExamples, answerMessage } from "../../compiler/bin/model/answer-text.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function inputs(t,name) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-replies-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = id=>join(dir,id+".gamma");
  const prepare = resolve(import.meta.dirname,"../auto-holdout/field",name,"prepare.mjs");
  const p = spawnSync(process.execPath,[prepare,join(dir,"app")],{encoding:"utf8"});
  assert.equal(p.status,0,p.stderr);
  return {dir,file,read:id=>answerFields(gamma,file("app/"+id))};
}

test("an entered slot requires matching fields on both routes",async t=>{
  const {read} = inputs(t,"pickup");
  const base = await read("base"), opened = base.rows.filter(r=>r.to==="Opened");
  assert.equal(opened.length,2);
  for (const row of opened) {
    const fields = row.fields.filter(f=>f.selection==="path");
    assert.deepEqual(fields.map(f=>f.request).sort(),["slot.bay","slot.lease","slot.parcel","slot.station"]);
    assert.ok(fields.every(f=>f.comparison==="equal" && f.examples.equal!==undefined));
    const w = base.traces[row.witness];
    assert.deepEqual(w.call.payload.slot,w.answer.slot);
  }
  assert.equal(answerExamples(base)[0].rank,2);
  // A sampled disagreement on Refer is real but does not invalidate
  // either proof on the route to Opened.
  assert(base.rows.some(r=>r.to==="Refer" && r.fields.some(f=>f.selection && f.examples?.different!==undefined)));
  const trial = structuredClone(base), row = trial.rows.find(r=>r.to==="Opened");
  const w = structuredClone(trial.traces[row.witness]);
  w.answer.slot.lease+="X";
  observeAnswer(trial,row,w);
  assert.equal(trial.disagreement.request,"slot.lease");
});

test("changing the lookup argument or the acceptance rule exposes a different lease",async t=>{
  const {read} = inputs(t,"pickup");
  for (const [id,op,state,field] of [
    ["p01","Directory.locate","Offered","station"],
    ["p05","Locker.history","Opened","slot.lease"],
    ["p07","Locker.release","Opened","slot.lease"]]) {
    const report = await read(id), first = answerExamples(report)[0];
    assert.equal(first.row.operation,op);
    assert.equal(first.row.to,state);
    assert.equal(first.field.request,field);
    assert.equal(first.field.comparison,"open");
    assert.equal(first.rank,1);
    assert.match(answerMessage(first),/can differ/);
    const {trace,call,answer} = first.witness, event=trace.at(-1).event;
    assert.equal(call.attemptId,event.attemptId);
    assert.equal(call.claimGen,event.claimGen);
    assert.deepEqual(answer,event.payload);
    const from = x=>field.split(".").reduce((v,k)=>v[k],x);
    assert.notEqual(from(call.payload),from(answer));
  }
});

test("the file must differ on a French answer that queues the publication",async t=>{
  const {read,dir,file} = inputs(t,"subtitle");
  assert.equal(answerExamples(await read("base"))[0].rank,2);
  const cut = answerExamples(await read("s03"))[0];
  assert.equal(cut.field.request,"cut");
  assert.equal(cut.field.comparison,"open");
  const out = join(dir,"report");
  const cmd = invoke(dir,gamma,["review",file("app/s01"),"--out",out]);
  assert.match(cmd.stdout,/Catalog\.locate\.french::Found in Checking → Queued .*file values must differ/);
  const {evidence:e} = JSON.parse(readFileSync(join(out,"report.json")));
  const result=e.currentAnswers, x=answerExamples(result)[0];
  assert.equal(x.rank,0);
  assert.equal(x.witness.call.attemptId,2);
  assert.notEqual(x.witness.call.payload.file,x.witness.answer.file);
  assert.equal(result.digest,e.currentInduction.digest);
  const script=readFileSync(join(out,"current",result.proof.file));
  assert.equal(hash(script),result.proof.digest);
  const z = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(z.status,0,z.stderr);
  assert.deepEqual(z.stdout.trim().split(/\s+/),["sat","unsat"]);
  assert.deepEqual(result.proof.expected,["sat","unsat"]);
});

test("a different spelling can match and a retired partner supplies no example",async t=>{
  const {read,file} = inputs(t,"subtitle");
  const original=readFileSync(file("app/base"),"utf8");
  const target=file("renamed");
  // Keep the request and its operation unchanged. Only rename the reply field.
  const renamed=original.replace("file: String, at:","media: String, at:").replaceAll(".file ",".media ");
  assert.notEqual(original,renamed);
  writeFileSync(target,renamed);
  const result=await answerFields(gamma,target);
  assert.equal(result?.status,"analyzed",result?.error);
  const row=result.rows.find(x=>x.to==="Queued");
  const f=row.fields.find(x=>x.request==="file" && x.answer==="media");
  assert.equal(f.comparison,"equal");
  assert.equal(f.selection,undefined);
  assert.notEqual(f.examples.equal,undefined);
  const waiting=(await read("s05")).rows.find(x=>x.operation.endsWith(".french") && x.to==="Queued");
  assert.equal(waiting.witness,undefined);
  const stale=await answerFields(gamma,target,"different");
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/changed/);
});
