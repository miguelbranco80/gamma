import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import test from "node:test";
import {hash} from "../../../compiler/bin/model/load.mjs";
import {pairedAnswer,pairedAnswerLines} from "../../../compiler/bin/model/paired-answer.mjs";
import {variants} from "./variants.mjs";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const programs=variants();
const diff=r=>r.evidence.sourceReplay?.change??r.evidence.search?.change;
const loadLines=r=>pairedAnswerLines(r,diff(r));

async function inspect(t,name,rule="",reverse=false) {
  const dir=mkdtempSync(join(tmpdir(),"paired-answer-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files=["main",name].map(n=>{
    const file=join(dir,n+".gamma");
    writeFileSync(file,programs[n]+(rule?"\ncontract { enforce gate on "+rule+" }\n":""));
    return file;
  });
  if (reverse) files.reverse();
  const args=["review",...files,"--brief","--out","report"];
  const result=spawnSync(gamma,args,{cwd:dir,encoding:"utf8",timeout:150000});
  assert.equal(result.status,name==="c"?0:1,result.stderr||result.stdout);
  const r=JSON.parse(readFileSync(join(dir,"report","report.json")));
  assert.equal(r.status,name==="c"?"preserved":"changed");
  const p=await pairedAnswer(gamma,files,r);
  assert.deepEqual(r.evidence.pairedAnswer,p && JSON.parse(JSON.stringify(p)));
  for (const line of loadLines(r)) assert.ok(result.stdout.includes(line),result.stdout);
  return {files,r,p,lines:loadLines(r)};
}

// An independent one-field oracle. Hold launch, calls, reply tag,
// scheduler and all other payload coordinates fixed in both builds.
function compare(p,fields,who) {
  assert.equal(p?.status,"sampled",p?.error);
  assert.deepEqual(p.controls.map(c=>c.field).sort(),fields);
  assert.equal(p.answers[who==="previous"?1:0].views.v1,"Scheduled");
  assert.equal(p.answers[who==="previous"?0:1].views.v1,"Contact the desk");
  for (const c of p.controls) {
    assert.equal(c.changed,who);
    const copy=structuredClone(p.inputs);
    const keys=c.field.split("."),last=keys.pop();
    const obj=keys.reduce((v,k)=>v[k],copy.at(-1).event.payload);
    assert.equal(obj[last],c.before);
    assert.notEqual(c.before,c.after);
    obj[last]=c.after;
    assert.deepEqual(copy,c.inputs);
    assert.deepEqual(c.answers.map(a=>a.views.v1),["Scheduled","Scheduled"]);
  }
}

for (const [name,fields] of Object.entries({
  a:["sky.filter"],b:["request"],c:[],d:[],e:["minutes"],f:["autoGuide","manualGuide"]
})) test("matched replies on paired review · "+name,async t=>{
  const {p,files,r,lines}=await inspect(t,name);
  if (!fields.length) {
    assert.equal(p,undefined);
    assert.deepEqual(lines,[]);
    return;
  }
  compare(p,fields,name==="e"?"current":"previous");
  assert.equal(lines.length,2);
  assert.ok(lines.every(line=>line.length<=124));
  assert.deepEqual(loadLines(JSON.parse(JSON.stringify(r))),lines);
  const [input]=p.inputs,[c]=p.controls;
  if (name==="a") {
    assert.equal(c.after,input.init.target.filter);
    assert.ok(lines[0].includes("start.target.filter = "+JSON.stringify(input.init.target.filter)));
    if (p.adjustedClock) assert.match(lines[0],/waited for timeout/);
    assert.equal(p.inputs[1].atMs,p.calls[0].timeoutMs);
  }
  if (name==="b") {
    assert.equal(c.after,input.init.code);
    assert.ok(lines[0].includes("start.code = "+JSON.stringify(input.init.code)));
  }
  if (name==="f") {
    assert.ok(p.controls.every(c=>c.before===false && c.after===true));
    assert.match(lines.join("\n"),/Changing either one alone/);
  }
  if (name==="e") {
    assert.equal(c.before,input.init.minimum);
    assert.ok(lines[0].includes("start.minimum = "+input.init.minimum));
    assert.equal(c.after,input.init.minimum+1);
    assert.equal(await pairedAnswer(gamma,files.toReversed(),r),undefined);
    // Even a rehashed search record needs to reproduce the actual difference.
    const fake=structuredClone(r),s=fake.evidence.search;
    if (s?.change) {
      s.change.after="Something else";
      s.replayDigest=hash(JSON.stringify([s.before.digest,s.after.digest,s.change]));
      assert.equal(await pairedAnswer(gamma,files,fake),undefined);
    }
  }
  for (const damage of [
    x=>x.changes=[],
    x=>x.evidence.currentInduction.guards.checked--,
    x=>x.evidence.previousInduction.digest="other",
    x=>x.evidence.currentExecutions.program.digest="other",
    x=>diff(x).before="other",
    x=>x.evidence.pairedAnswer.controls[0].inputs.pop(),
    x=>x.evidence.pairedAnswer.calls.pop(),
    x=>x.evidence.pairedAnswer.answers.reverse()
  ]) {
    const stale=structuredClone(r);
    damage(stale);
    assert.deepEqual(loadLines(stale),[]);
  }
});

test("a guard can allow only one of the two controls after a reverse edit",async t=>{
  const {p,lines}=await inspect(t,"f","Scheduler.retrieve::Located(key, slot) => !slot.autoGuide",true);
  compare(p,["manualGuide"],"current");
  assert.match(lines.join("\n"),/Changing only manualGuide to true/);
});

test("do not show a one-field example that a guard refuses",async t=>{
  const {p,lines}=await inspect(t,"e","Scheduler.allot::Granted(key, sky, minutes, slot) => slot.minutes == minutes");
  assert.equal(p,undefined);
  assert.deepEqual(lines,[]);
});
