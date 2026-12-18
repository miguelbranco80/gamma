import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {pairedAnswer,pairedAnswerLines} from "../../../compiler/bin/model/paired-answer.mjs";
import {flagEdits} from "../../../compiler/bin/model/paired-reversal.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {fields,program} from "./three-flags.mjs";

const view=(rule,flags)=>{
  const n=Number(flags.top)+2*Number(flags.side)+4*Number(flags.base);
  return (rule>>n)&1?"Open":"Closed";
};

async function inspect(t,a,b,guard="",fullTrace=false) {
  const {file,dir}=fixture(t,program(a,0)+guard);
  const other=join(dir,"next.gamma"),files=[file,other];
  writeFileSync(other,program(b,0)+guard);
  const result=spawnSync(gamma,["review",...files,"--brief","--out","report"],
    {cwd:dir,encoding:"utf8",timeout:150000});
  assert.equal(result.status,1,result.stderr);
  const report=JSON.parse(readFileSync(join(dir,"report/report.json")));
  const e=report.evidence,p=e.pairedAnswer,d=e.sourceReplay?.change??e.search?.change;
  assert.equal(report.status,"changed");
  assert.equal(p?.status,"sampled",p?.error);
  assert.ok(p.attempts<=12);
  assert.deepEqual(p,JSON.parse(JSON.stringify(await pairedAnswer(gamma,files,report))));
  const flags=p.inputs.at(-1).event.payload;
  const actual=answers=>answers.map(answer=>answer.views.v1);
  const outcome=flags=>[view(a,flags),view(b,flags)];
  assert.deepEqual(actual(p.answers),outcome(flags));
  assert.notEqual(view(a,flags),view(b,flags));
  for (const s of p.switches) {
    const copy=structuredClone(p.inputs);
    const row=copy.at(-1).event.payload;
    assert.equal(row[s.field],s.before);
    row[s.field]=!s.before;
    assert.deepEqual(s.inputs,copy);
    const next=outcome(row);
    assert.deepEqual(actual(s.answers),next);
    if (s.result==="swapped") assert.deepEqual(s.answers,p.answers.toReversed());
    else {
      assert.equal(next[0],next[1]);
      assert.ok(["previous","current"].includes(s.result));
      assert.deepEqual(s.answers,[p.answers[Number(s.result==="current")],p.answers[Number(s.result==="current")]]);
    }
  }
  const lines=pairedAnswerLines(report,d,fullTrace);
  if (fullTrace) {
    const payload=JSON.stringify(d.trace.at(-1).event.payload);
    assert.equal(result.stdout.split(payload).length,2,result.stdout);
    assert.match(lines[0],/Kept the same requests and times/);
    assert.ok(pairedAnswerLines(report,d)[0].includes(payload));
  }
  assert.equal(lines.length,2);
  for (const line of lines) assert.ok(result.stdout.includes(line) && line.length<=124,result.stdout);
  const changed=structuredClone(report);
  changed.evidence.pairedAnswer.switches[0].inputs.pop();
  assert.deepEqual(pairedAnswerLines(changed,d),[]);
  return {p,lines};
}

test("all flags share the same calls, one swaps the releases while two give the same answer",async t=>{
  const {p,lines}=await inspect(t,254,253);
  assert.deepEqual(p.switches.map(s=>s.field).sort(),fields.toSorted());
  assert.deepEqual(p.switches.filter(s=>s.result==="swapped").map(s=>s.field),["top"]);
  assert.match(lines[1],/top → answers swapped/);
  assert.match(lines[1],/(side or base|base or side) → both gave v1 "Open"/);
});

test("a contract that blocks one flip leaves the other two examples",async t=>{
  const rule="\ncontract { enforce block on Gate.release::Done(k,r) => !r.base }\n";
  const {p,lines}=await inspect(t,254,255,rule);
  assert.deepEqual(p.switches.map(s=>s.field).sort(),["side","top"]);
  assert.ok(p.switches.every(s=>s.result==="current"));
  assert.doesNotMatch(lines[1],/base/);
});

test("flipping a nested reply field preserves all earlier events and skips tagged values",()=>{
  const flags={rack:{signal:true},items:5,detail:{tag:"Some",value:false}};
  const inputs=[{init:{signal:false}},{event:{kind:"Gate.release::Done",payload:flags}}];
  const changes=[...flagEdits({inputs})];
  assert.equal(changes.length,1);
  assert.equal(changes[0].field,"rack.signal");
  assert.deepEqual(changes[0].changed[0],inputs[0]);
  assert.deepEqual(changes[0].changed[1].event.payload,{...flags,rack:{signal:false}});
  assert.equal(flags.rack.signal,true);
});

test("a complete replay prints the final flags once and keeps the one-at-a-time controls",async t=>{
  const {p}=await inspect(t,150,105,"",true);
  assert.equal(p.switches.length,3);
  assert.ok(p.switches.every(s=>s.result==="swapped"));
});
