// Test the public CLI and then read the same proof directory independently.
// A concise display is allowed to select evidence, never to weaken a gate.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
function inspect(t,id,flags=[]) {
  const { source, previous } = subjects.find(x=>x.id===id);
  const root=mkdtempSync(join(tmpdir(),"gamma-highlights-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"app.gamma"),source);
  writeFileSync(join(root,"before.gamma"),previous);
  const run = (...args)=>{
    const x = spawnSync(gamma,["review",...args],{cwd:root,encoding:"utf8",timeout:95000,maxBuffer:32<<20});
    assert.ifError(x.error);
    assert.equal(x.signal,null,x.stderr);
    return x;
  };
  const result = run("app.gamma","--out","audit","--brief",...flags);
  const report = JSON.parse(readFileSync(join(root,"audit/report.json")));
  const copy = structuredClone(report);
  const text = brief(report,"audit");
  assert.deepEqual(report,copy);
  assert.equal(result.stdout,text+"\n");
  assert.ok(text.split("\n").length<=11);
  assert.ok(text.split("\n").every(x=>x.length<=128));
  assert.doesNotMatch(text,/\b(undefined|NaN)\b|\[object Object\]/);
  assert.equal(result.status,{analyzed:0,preserved:0,changed:1,review:1,incompatible:1,failed:1,invalid:1,unverified:2}[report.status]);
  return {text,run,report};
}

test("a lookup can ask about the wrong order after restart",t=>{
  const {text,report} = inspect(t,"badge/receipt-owner",["--recover"]);
  assert.equal(report.status,"analyzed");
  assert.match(text,/Press.print used order "order-1". Press.receipt used order "person-1"/);
  assert.match(text,/Full evidence in audit\/report.json/);
  assert.ok(report.evidence.recovery.crashes>0);
  assert.ok(report.evidence.currentExecutions.explored.decisions>0);
});

test("a recovered duplicate belongs to the program or to transport",t=>{
  const repeat=inspect(t,"badge/retry-after-loss",["--recover"]).text;
  const normal=inspect(t,"badge/unchanged",["--recover"]).text;
  assert.match(repeat,/program repeated Press.print/);
  assert.match(normal,/Delivering Press.print twice/);
  assert.doesNotMatch(normal,/program repeated/);
  for (const s of [normal,repeat]) assert.match(s,/1 with exact deduplication/);
});

test("a concrete changed field and the time of the event survive shortening",t=>{
  const {run}=inspect(t,"appointment/strict-cutoff");
  const changed=run("before.gamma","app.gamma","--brief");
  assert.equal(changed.status,1);
  assert.match(changed.stdout,/CHANGED/);
  assert.match(changed.stdout,/status changed from "no-show" to "checked-in"/);
  assert.match(changed.stdout,/CheckIn at 3s/);
  const same=run("app.gamma","app.gamma","--brief");
  assert.equal(same.status,0,same.stdout);
  assert.match(same.stdout,/PRESERVED/);
  assert.match(same.stdout,/fresh starts/);
  const json=run("app.gamma","--brief","--json");
  assert.equal(JSON.parse(json.stdout).status,"analyzed");
  assert.equal(json.status,0);
});

test("the first diagnostic or confirmed stop survives without a successful model",t=>{
  const invalid=inspect(t,"badge/drop-recovery");
  assert.match(invalid.text,/INVALID[^]*E0602[^]*UncertainCrash/);
  assert.ok(!invalid.report.evidence.currentExecutions);
  const failed=inspect(t,"badge/ignored-result");
  assert.match(failed.text,/FAILED[^]*Rendering after Press.proof::Ready was ignored/);
  const refusal=failed.run("app.gamma","--brief","--out","audit");
  assert.equal(refusal.status,2);
  assert.match(refusal.stdout,/UNVERIFIED/);
  assert.doesNotMatch(refusal.stdout,/PRESERVED/);
});

test("the report shows the actual cutoff result and the old field used for a different lookup key",async t=>{
  const { cases } = await import("../auto-holdout/radio/prepare.mjs");
  const root=mkdtempSync(join(tmpdir(),"gamma-radio-lookup-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"app.gamma"),cases.find(c=>c.test==="restart").source);
  const result=spawnSync(gamma,["review","app.gamma","--brief"],{cwd:root,encoding:"utf8",timeout:95000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Take queued Playout.queue at its cutoff. Immediate dispatch returned Expired/);
  assert.match(result.stdout,/Playout.lookup.slot equals Playout.queue.cue.track. Check cue.slot too/);
});

test("equal answers with different records and simultaneous replies have distinct explanations",()=>{
  // Check the formatter independently of the much larger execution tests.
  const input = kind=>({event:{kind}});
  const sample = { evidence:{
    current:{},currentExecutions:{status:"sampled"},
    orders:{differences:[{atMs:20,kind:"reply-reply",replayed:true,
      before:[input("ReadLeft"),input("ReadRight")],change:{path:"views.caption.offset",before:-2,after:2}}]},
    writeOutcomes:{status:"sampled",callers:[
      {recorded:{inputs:[input("Stop")]},ending:{tag:"Stopped"},write:{kind:"Device.start"}},
    ],answers:[]},
  }, files:["app.gamma"],status:"analyzed" };
  assert.match(brief(sample),/Stop ended in Stopped with either zero or one Device.start record/);
  assert.match(brief(sample),/20ms · Reversing ReadLeft \/ ReadRight · caption.offset changed from -2 to 2/);
  sample.evidence.orders.differences[0].replayed=false;
  sample.evidence.writeOutcomes.status="unverified";
  assert.doesNotMatch(brief(sample),/ReadLeft|Stopped/);
});

test("the search location need not be the expression that failed on that step",()=>{
  const result={status:"failed",files:["old.gamma","new.gamma"],evidence:{
    currentExpressions:{status:"failed",firstFailure:{from:"Second",event:"Lock",replayed:true,
      target:{line:14,label:"let total"},message:"division by zero"}},
    previousExecutions:{status:"failed",program:{ignoredEnforcements:1},
      firstFailure:{trace:[{init:{}},{event:{kind:"Approve"}}],replayed:true,message:"outside integer range"}}
  }};
  const text=brief(result);
  assert.match(text,/Candidate · SQLite with guards · Second on Lock · division by zero/);
  assert.match(text,/Search started at line 14 · let total/);
  assert.doesNotMatch(text,/let total failed/);
  assert.match(text,/Previous · Replayed decision without executable guards · Approve · outside integer range/);
});

test("a changed public answer can sit behind exactly the same internal state",()=>{
  const reply=kind=>({inputs:[{event:{kind}}]});
  const ending={tag:"Waiting",views:{status:"Check counter 5"}};
  const report={files:["app.gamma"],status:"analyzed",evidence:{
    current:{},currentExecutions:{status:"sampled"},
    writeOutcomes:{status:"sampled",callers:[],answers:[{ending,
      noRecord:reply("Desk.submit::Done"),recorded:reply("Desk.submit::TimedOut")}]}
  }};
  assert.match(brief(report),/0 records.*1 record.*status "Check counter 5"/);
  ending.views.status="Call counter 5";
  assert.match(brief(report),/status "Call counter 5"/);
});

test("a long predicate cannot hide the value that was actually rejected",()=>{
  const failure={from:"Measuring",event:"Sample",target:{line:9,label:"volume"},
    trace:[{atMs:1000,event:{kind:"Sample",payload:{count:1601,width:1}}}],
    message:"Refinement check failed for Units (where "+("x".repeat(200))+"): received 0"};
  const text=brief({status:"failed",files:["app.gamma"],evidence:{currentExpressions:{firstFailure:failure}}});
  assert.match(text,/Units · received 0/);
  assert.match(text,/Input at 1s · .*1601.*width/);
});
