import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerExits, callerWaitText } from "../../compiler/bin/model/caller-exits.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke, stripped } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-caller-class-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  return {dir,file};
}
function replay(dir,proof,expected) {
  const file = join(dir,proof.file);
  assert.equal(hash(readFileSync(file)),proof.digest);
  assert.deepEqual(proof.expected,expected);
  assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/),expected);
}

const payout = stripped("04-bench/exp2-payout/intro/review.gamma")
  .replace("event { Recheck }","event { Recheck { cents: Cents } }")
  .replace(/on Recheck => \{([^}]+)\}/,
    "on Recheck(e) => { if e.cents == cents - e.cents { $1 } else { stay NeedsReview } }");

test("a guarded one-cent trace explains every odd amount once idle",t=>{
  const {dir} = setup(t,payout);
  const brief = invoke(dir,bin,["review","main.gamma","--out","inspect","--brief"]);
  assert.equal(brief.status,0,brief.stdout);
  const {evidence} = JSON.parse(readFileSync(join(dir,"inspect/report.json")));
  const [row] = evidence.currentExecutions.liveWork.callerExits.rows;
  const {facts,proof,wider,sample} = row.closed;
  assert.deepEqual(facts,[{key:"start.cents",equal:true,value:1}]);
  assert.equal(sample.before.context.cents,1);
  assert.equal(row.exit.before.context.cents,2);
  assert.deepEqual(wider.condition,{key:"start.cents",op:"notMultipleOf",value:2});
  assert.equal(wider.anotherTypedValue,3);
  assert.match(wider.scope,/may never reach/);
  const dirOut = join(dir,"inspect/current");
  replay(dirOut,proof,["sat","unsat"]);
  replay(dirOut,wider.proof,["sat","sat","unsat","unsat"]);
  assert.notEqual(proof.file,wider.proof.file);
  for (const text of [brief.stdout,callerWaitText(row,true)]) {
    assert.match(text,/This holds whenever NeedsReview is idle and start.cents is odd\./);
    assert.match(text,/In another run with start.cents = 2, Recheck entered Checking/);
  }
});

const init = (first=1)=>({init:{first},atMs:0});
const event = (kind,payload)=>({event:{kind,...(payload && {payload})},atMs:0});
async function check(t,source,paths) {
  const {dir,file} = setup(t,source), p = await program(bin,file);
  const waits = callerExits(p,liveWork(bin,p));
  assert.ok(waits);
  for (const path of paths) {
    let frame;
    for (const [i,input] of path.entries()) {
      const next = advance(p,frame,input).frame;
      assert.ok(next);
      waits.observe(frame,next,path.slice(0,i+1));
      frame = next;
    }
  }
  const result = await waits.check(bin,file,dir);
  assert.equal(result.status,"sampled",result.error);
  const row = result.rows.find(r=>r.closed);
  assert.ok(row?.closed,JSON.stringify(result));
  const {closed:{callers,proof,wider}} = row;
  const active = callers.map(()=>"sat");
  replay(dir,proof,[...active,"unsat"]);
  if (wider) replay(dir,wider.proof,[...active,...active,"unsat","unsat"]);
  assert.deepEqual(result.skipped,[]);
  return {row,file,dir};
}

const stages = `module Stages
version 1
type Count = Int where self >= 0 && self <= 8
event { Adjust Finish { part: Count } }
states v1 { Waiting(Count) terminal Done }
machine Stages {
  init(first: Count) => enter Waiting(first)
  state Waiting(n) {
    on Adjust => {
      if n == 3 { stay Waiting(5) } else {
        if n == 5 { stay Waiting(7) } else { stay Waiting(n) }
      }
    }
    on Finish(e) => {
      if e.part == n - e.part { enter Done } else { stay Waiting(n) }
    }
  }
}`;
const finish = part=>event("Finish",{part});
const paths = [[init(),finish(1)],[init(8),finish(4)]];

test("a second caller may change the saved number while preserving the class",async t=>{
  const {row} = await check(t,stages,paths);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:1}]);
  assert.deepEqual(row.closed.wider.condition,{key:"saved",op:"notMultipleOf",value:2});
  assert.deepEqual(row.closed.callers,["Adjust","Finish"]);
});

test("an escape after three adjustments prevents generalization, preserving the one-value proof",async t=>{
  const escape = stages.replace("else { stay Waiting(n) }","else { if n == 7 { stay Waiting(8) } else { stay Waiting(n) } }");
  const {row,file} = await check(t,escape,paths);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:1}]);
  assert.equal(row.closed.wider,undefined);
  const {machine} = await enforcedProgram(bin,file,await enforcedProgram(bin,file));
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"escape",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(machine,"job",{first:3});
  for (const value of [5,7,8]) assert.deepEqual(db.dispatchEvent(machine,"job",{kind:"Adjust"}).state,{tag:"Waiting",value});
  assert.equal(db.dispatchEvent(machine,"job",finish(4).event).state.tag,"Done");
});

test("a single legal odd value is no wider than the old proof",async t=>{
  const tiny = stages.replace("self <= 8","self <= 2")
    .replace(/on Adjust[^]*?on Finish/,"on Adjust => stay Waiting(n)\n    on Finish");
  const {row} = await check(t,tiny,[[init(),finish(1)],[init(2),finish(1)]]);
  assert.equal(row.closed.wider,undefined);
});

test("cutoffs and exceptions include only values closed under adjustment",async t=>{
  for (const [rule,op] of [["n >= 8","<"],["n == 8","!="]]) {
    const gate = stages.replace("self <= 8","self <= 10").replace("e.part == n - e.part",rule);
    const {row} = await check(t,gate,paths);
    assert.deepEqual(row.closed.wider.condition,{key:"saved",op,value:8});
  }
});

test("text exclusions use source literals and never echo them as solver syntax",async t=>{
  const pickup = stripped("compiler/starter/machine/main.gamma").replace("enter Collected(shelf)",
    'if shelf == "A" { stay Ready(shelf) } else { if shelf == "B) shelved" { enter Collected(shelf) } else { stay Ready(shelf) } }');
  const collect = shelf=>[{init:{},atMs:0},event("Arrive",{shelf}),event("Collect")];
  const {row,dir} = await check(t,pickup,[collect("A"),collect("B) shelved")]);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:"A"}]);
  assert.deepEqual(row.closed.wider.condition,{key:"saved",op:"!=",value:"B) shelved"});
  assert.equal(row.closed.wider.anotherTypedValue,"");
  assert.doesNotMatch(readFileSync(join(dir,row.closed.wider.proof.file),"utf8"),/shelved/);
});

test("parity covers signed amounts, including negative odds and even zero",async t=>{
  const signed = stages.replace("self >= 0","self >= 0 - 8");
  const lower = await check(t,signed,[[init(-3),finish(0)],[init(-2),finish(-1)]]);
  assert.deepEqual(lower.row.closed.wider.condition,{key:"saved",op:"notMultipleOf",value:2});
  const reverse = signed.replace("e.part == n - e.part","e.part == n - e.part - 1");
  const upper = await check(t,reverse,[[init(0),finish(1)],[init(1),finish(0)]]);
  assert.deepEqual(upper.row.closed.wider.condition,{key:"saved",op:"multipleOf",value:2});
  assert.match(callerWaitText(upper.row),/the saved value is even/);
});
