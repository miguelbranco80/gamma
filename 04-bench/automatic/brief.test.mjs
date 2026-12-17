// Test the public CLI and then read the same proof directory independently.
// A concise display is allowed to select evidence, never to weaken a gate.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { answerMessage } from "../../compiler/bin/model/answer-text.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";
import { variants } from "../auto-holdout/fresh/conference/variants.mjs";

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

test("the conference overflow reproduces from the short report alone",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-brief-replay-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,variants.find(v=>v.id==="overwrite-mark").source);
  const {status,stdout}=spawnSync(gamma,["review",file,"--brief"],{encoding:"utf8",timeout:95000});
  assert.equal(status,1,stdout);
  assert.match(stdout,/outside the safe integer range/);
  const inputs=[...stdout.matchAll(/Replay (\d)\/4 · (\d+)ms (start|Review) (.+)$/gm)]
    .map(([,n,time,kind,data])=>({n:Number(n),time:Number(time),kind,data:JSON.parse(data)}));
  assert.deepEqual(inputs.map(x=>x.n),[1,2,3,4]);
  assert.deepEqual(inputs.map(x=>x.kind),["start","Review","Review","Review"]);
  const [start,first,replacement,final]=inputs;
  assert.ok(!Number.isSafeInteger(replacement.data.score+final.data.score));
  const {bindings:{submissionMachine:m}}=await compile(gamma,file);
  let now=start.time;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>now});
  t.after(()=>db.close());
  // Zero is also outside the accepted scale but cannot overflow the sum.
  for (const [id,score] of [["printed",replacement.data.score],["control",0]]) {
    now=start.time;
    db.createInstance(m,id,start.data);
    const submit=({time,kind,data})=>{
      now=time;
      return db.dispatchEvent(m,id,{kind,payload:data});
    };
    submit(first);
    submit({...replacement,data:{...replacement.data,score}});
    const saved=db.getState(id);
    assert.equal(saved.state.value.score,score);
    if (id==="printed") {
      assert.throws(()=>submit(final),ArithmeticError);
      assert.deepEqual(db.getState(id),saved);
    } else assert.ok(submit(final).accepted);
  }
});

test("omit a long replay as a whole and keep unconfirmed traces out",()=>{
  const event={atMs:0,event:{kind:"Lock",payload:1}};
  const f={replayed:true,name:"ArithmeticError",from:"Waiting",event:"Lock",step:2,
    message:"division by zero",target:{line:4,label:"let x"},
    trace:[{atMs:0,init:{id:"a".repeat(200)}},event,event]};
  const show=()=>brief({files:["app.gamma"],status:"failed",evidence:{currentExpressions:{firstFailure:f}}});
  assert.match(show(),/Last input at 0ms · 1 · earlier steps omitted/);
  assert.doesNotMatch(show(),/aaaa|Replay/);
  f.trace[0].init.id="two  spaces";
  assert.doesNotMatch(show(),/two spaces/);
  f.trace[0].init.id="short";
  assert.match(show(),/Lock 1 → 0ms Lock 1/);
  f.replayed=false;
  assert.doesNotMatch(show(),/short|Replay/);
});

test("a failed public read keeps its view name and distinguishes a value from an error",async t=>{
  const {versions}=await import("../auto-holdout/museum/variants.mjs");
  const dir=mkdtempSync(join(tmpdir(),"gamma-card-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const id of ["base","I"]) writeFileSync(join(dir,id+".gamma"),versions.get(id));
  const result = spawnSync(gamma,["review","base.gamma","I.gamma","--out","proof","--brief"],
    {cwd:dir,encoding:"utf8",timeout:95000});
  assert.ifError(result.error);
  assert.equal(result.status,1,result.stderr+result.stdout);
  assert.match(result.stdout,/SQLite committed Away\. Reading view v1 failed/);
  assert.match(result.stdout,/v1 returned a value before\. The candidate read failed with ProtocolError/);
  assert.doesNotMatch(result.stdout,/Replayed decision|pending|Replayed read/);
  const report=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.equal(report.evidence.currentExecutions.firstFailure.view,"v1");
  delete report.evidence.currentViews;
  assert.match(brief(report),/Replayed read of v1 .* Reading/);
  const c=report.evidence.search.change;
  [c.before,c.after]=[c.after,c.before];
  assert.match(brief(report),/v1 failed with ProtocolError before\. The candidate returned a value/);
  c.after={failed:"ProtocolError",message:"other failure"};
  assert.match(brief(report),/ProtocolError gave different messages/);
  delete c.readFailure;
  assert.doesNotMatch(brief(report),/failed in both versions/);
});

test("only exact timer deadlines get compact time units",()=>{
  const change={path:"timers[0].due",before:1209600000,after:604800000};
  const show=()=>brief({files:["a","b"],status:"changed",evidence:{search:{change}}});
  assert.match(show(),/changed from 14d to 7d/);
  change.after++;
  assert.match(show(),/changed from 14d to 604800001ms/);
  change.path="views.v1.due";
  assert.match(show(),/changed from 1209600000 to 604800001/);
});

test("skipped reply fields never lose their separate guard qualification to clipping",()=>{
  const reply="Catalog.publish::Decided",row={reply,read:["accepted","revision"],unused:["change","previous"]};
  const sample={files:["app.gamma"],status:"analyzed",evidence:{
    current:{requestSources:{replyData:{unusedFields:[row]}}},
    currentExecutions:{status:"sampled",separateReplyRules:[{target:reply}]}
  }};
  assert.match(brief(sample),/skip \[change, previous\]\. Separate reply rules apply\./);
  row.unused[0]="veryLongField".repeat(12);
  assert.match(brief(sample),/skip 2 fields\. Separate reply rules apply\./);
  assert.doesNotMatch(brief(sample),/…/);
});

test("name every required field that fits and keep the complete mapping in the full report",()=>{
  const matches=["attempt","bib","heat","millis"].map(answer=>({request:"score."+answer,answer,
    comparison:"equal",examples:{equal:0}}));
  const row={state:"Sending",event:"Board.post::Saved",to:"Posted",lines:[60],witness:0,fields:matches};
  const r={files:["desk.gamma"],status:"analyzed",evidence:{current:{},
    currentExecutions:{status:"sampled"},currentAnswers:{status:"analyzed",rows:[row]}}};
  assert.match(brief(r),/requires matching score\.attempt, score\.bib, score\.heat, score\.millis\./);
  matches[2].answer="track";
  assert.match(brief(r),/score\.heat → track/);
  matches.push({...matches[0],request:"score."+"long".repeat(32),answer:"clock"});
  assert.match(brief(r),/score\.millis and 1 more/);
  assert.doesNotMatch(brief(r),/…/);
  assert.ok(answerMessage({row,matches}).includes(matches[4].request+" → clock"));
});
