import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { scriptedRun } from "../../compiler/bin/model/scripted-run.mjs";
import { readClaims } from "../../compiler/bin/model/matching-examples.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const load = file => readFileSync(join(import.meta.dirname,file),"utf8");
const finish = load("timing/safe.gamma");
const lane = finish.replace(".right(heat, 2,", ".right(heat, 1,");
const label = finish.replace('result: "Lane 1"', 'result: "Lane 2"');

function review(t,source,blockedStart) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-matching-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  const run = invoke(dir,gamma,["review",file,"--out","evidence"]);
  assert.equal(run.status,blockedStart ? 1 : 0,run.stderr+run.stdout);
  const r = JSON.parse(readFileSync(join(dir,"evidence/report.json"),"utf8"));
  assert.equal(r.status,blockedStart ? "failed" : "analyzed");
  assert.equal(r.evidence.guardDomain?.blockedStart,blockedStart);
  if (blockedStart) {
    const {checks,examples} = r.evidence.guardDomain;
    const rule = checks.find(x=>x.operation===blockedStart && !x.reply);
    assert.equal(rule.status,"none");
    assert.deepEqual(rule.proof.expected,["sat","unsat","sat"]);
    const proof = invoke(dir,"z3",[join("evidence","current",rule.proof.file)]);
    assert.equal(proof.status,0,proof.stderr+proof.stdout);
    assert.deepEqual(proof.stdout.trim().split(/\r?\n/),rule.proof.expected);
    assert.ok(examples.length && examples.every(x=>x.blocked?.operation===blockedStart));
    assert.match(run.stdout,/Cannot start.*TimerDesk\.read\.right/);
    assert.match(run.stdout,/No state or request was saved/);
  }
  const { currentExecutions:c } = r.evidence;
  assert.equal(c.status,"sampled",c.error);
  const { questions=[], gaps=[] } = c.matchingExamples ?? {};
  return { file, questions, gaps, text:run.stdout };
}

test("an identical body on two independently handled lanes remains advisory", async t=>{
  assert.deepEqual(review(t,finish).questions,[]);
  const {file,questions,text} = review(t,lane);
  assert.match(text,/TimerDesk\.read\.left.*TimerDesk\.read\.right.*"lane":1/);
  assert.match(text,/Should both lanes/);
  assert.deepEqual(questions.map(r=>r.type),["lanes"]);
  const [{inputs,claims,trace}] = questions[0].samples;
  assert.deepEqual(claims.map(r=>r.attemptId),[1,2]);
  assert.deepEqual(claims[0].payload,claims[1].payload);
  assert.equal(claims[0].payload.lane,1);
  assert.deepEqual(trace.slice(1).map(s=>s.event),
    ["TimerDesk.read.left::Clocked","TimerDesk.read.right::Clocked"]);
  const p = await program(gamma,file,await program(gamma,file));
  await scriptedRun(p,async run=>{
    await run.step(inputs[0]);
    await run.claim(inputs.slice(1).map(t=>t.event));
    assert.deepEqual(readClaims(run,claims),claims);
    // A row with the right route, ID and generation can still be wrong.
    run.store.db.prepare("UPDATE outbox SET payload_json=? WHERE attempt_id=?")
      .run(JSON.stringify({...claims[1].payload,lane:2}),2);
    assert.throws(()=>readClaims(run,claims),/Stored body changed/);
  });
});

test("a hedged read, a coincidental match and a blocked send produce no question", t=>{
  const hedge = load("lanes/race.gamma").replace('"second"','"first"');
  assert.deepEqual(review(t,hedge).questions,[]);
  const sometimes = lane.replace("Finish(heat: String)","Finish(heat: String, same: Bool)")
    .replace(".right(heat, 1,", ".right(heat, if same { 1 } else { 2 },");
  assert.deepEqual(review(t,sometimes).questions,[]);
  const rule = `
contract { enforce correct on TimerDesk.read.right(key, n) => n == 2 }`;
  assert.deepEqual(review(t,finish+rule).questions,[]);
  const blocked = review(t,lane+rule,"TimerDesk.read.right");
  assert.deepEqual(blocked.questions,[]);
  assert.ok(blocked.gaps.length);
});

test("the complete card coincides in two actual runs and differs on a third", t=>{
  const {questions,text} = review(t,label);
  assert.match(text,/Lane 2.*margin/);
  assert.match(text,/Should callers distinguish/);
  assert.deepEqual(questions.map(q=>q.type),["views"]);
  const [{samples,path}] = questions;
  assert.equal(path,"v1.result");
  const [a,b,c] = samples;
  assert.deepEqual(new Set([a.name,b.name]),new Set(["First","Second"]));
  assert.deepEqual(a.views,b.views);
  for (const run of samples) {
    const [left,right] = run.inputs.slice(1).map(t=>t.event.payload);
    assert.equal(run.name,left===right ? "Tie" : left<right ? "First" : "Second");
    assert.equal(run.views.v1.margin,Math.abs(left-right));
    assert.deepEqual(run.trace.map(row=>row.event),a.trace.map(row=>row.event));
  }
  assert.equal(a.views.v1.result,"Lane 2");
  assert.equal(c.views.v1.result,"Tie");
  const two = label + finish.slice(finish.indexOf("view v1")).replace("view v1","view v2");
  assert.deepEqual(review(t,two).questions,[]);
});

const batch = `module Sorting
version 1
event { Inspect(Int) }
states v1 { Waiting terminal Chilled terminal Frozen terminal Other }
machine Sorting {
  init() => enter Waiting
  state Waiting {
    on Inspect(x) => if x < 0 { enter Frozen } else if x == 0 { enter Chilled } else { enter Other }
  }
}
view v1 -> String {
  Waiting => "open"
  Chilled => "cold" Frozen => "cold" Other => "else"
}`;
test("explicit grouping is quiet across lines. Separate arms on one line stay separate",t=>{
  const joined = batch.replace('Chilled => "cold" Frozen','Chilled\n    | Frozen');
  assert.deepEqual(review(t,joined).questions,[]);
  const separate = review(t,batch);
  assert.equal(separate.questions[0]?.type,"views",JSON.stringify(separate.gaps));
  const uniform = batch.replace('Other => "else"','Other => "cold"');
  assert.deepEqual(review(t,uniform).questions,[]);
});

test("one persisted tag can contain different terminal constructors",t=>{
  const source = batch
    .replace("event { Inspect(Int) }","type Answer = Chilled | Frozen | Other\nevent { Inspect(Int) }")
    .replace("terminal Chilled terminal Frozen terminal Other","terminal Done(Answer)")
    .replace(/enter (Chilled|Frozen|Other)/g,"enter Done($1)")
    .replace('Chilled => "cold" Frozen => "cold" Other => "else"',
      'Done(d) => match d { Chilled => "cold" Frozen => "cold" Other => "else" }');
  const {questions,gaps} = review(t,source);
  assert.equal(questions[0]?.type,"views",JSON.stringify(gaps));
  const [a,b,c] = questions[0].samples;
  assert.equal(c.name,"Done.Other");
  assert.equal(a.state.tag,b.state.tag);
  assert.notEqual(a.state.value.tag,b.state.value.tag);
});
