// The example gate is existential. It can pass on a different execution
// of the original formula, never on an empty search or a model path alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { conflict } from "../../../compiler/bin/model/witness-store.mjs";

const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const machine = `module Office
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
event { Reply }
states v1 { Asked terminal Refused terminal Empty }
machine Office(x: Int) {
  init() => { if never(x) { enter Refused } else { enter Asked } }
  state Asked { on Reply => enter Empty }
}
view v1 -> String { Asked => "waiting" Refused | Empty => "finished" }`;
const policy = `contract {
  witness done: view(v1) == "finished"
  witness reply: seen(Reply) && is_terminal
}`;

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(),"example-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save = (name,body,mode) => writeFileSync(join(dir,name),body,{mode});
  save("office.gamma",machine);
  save("owner.policy",policy);
  const run = (names,expected,args=[],env=process.env) => {
    const r = spawnSync(gamma,["verify","office.gamma","--policy","owner.policy","--json",
      ...names.flatMap(name=>["--require",name]),...args],
    {cwd:dir,env,encoding:"utf8",timeout:90000,maxBuffer:8<<20});
    assert.ifError(r.error);
    assert.equal(r.status,expected,r.stderr+r.stdout.slice(0,400));
    return JSON.parse(r.stdout);
  };
  return {dir,save,run};
}

test("one executable answer suffices even when TLC chose another way to print it",t=>{
  const {dir,run,save} = workspace(t);
  const r = run(["Reach_done","Example_done","Example_reply"],0,["--out","archive"]);
  assert.equal(r.status,"bounded");
  assert.match(r.replay,/--require 'Example_reply'/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,"archive/report.json"),"utf8")),r);
  for (const w of r.witnesses) {
    assert.equal(w.exampleRequired,true);
    assert.equal(w.execution.observed.state,"Empty");
    assert.equal(w.execution.proof.holds,true);
  }
  const [done,reply]=r.witnesses;
  assert.equal(reply.execution.status,"replayed");
  assert.equal(done.trace.at(-1).state,"Refused");
  assert.equal(done.execution.status,"other-execution");
  assert.equal(done.execution.inputs[1].event.kind,"Reply");
  save("owner.policy",policy.replace("witness done","witness renamed"));
  assert.ok(run(["Example_done"],1).diagnostics.some(d=>d.code==="E0806"));
});

test("missing sampling support blocks only required examples, with the TLC verdict intact",t=>{
  const {dir,save,run} = workspace(t);
  save("node","#!/bin/sh\nexit 127\n",0o755);
  const env = {...process.env, PATH:dir+":"+process.env.PATH};
  assert.equal(run(["Reach_reply"],0,[],env).status,"bounded");
  const r = run(["Example_reply"],1,[],env);
  assert.equal(r.status,"unverified");
  assert.equal(r.controlStatus,"bounded");
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0828"]);
  assert.equal(r.diagnostics[0].file,"owner.policy");
  assert.equal(r.witnesses[1].execution.status,"unavailable");
  assert.equal(r.witnesses[0].exampleRequired,undefined);
});

test("a blocked send stays unconfirmed and a proved exclusion keeps its own diagnostic",t=>{
  const {save,run}=workspace(t);
  save("office.gamma",readFileSync(join(import.meta.dirname,"../timing/safe.gamma"),"utf8")+
    "\ncontract { enforce impossible on TimerDesk.read.left(sent, slot) => slot == 2 }");
  save("owner.policy","contract { witness pending_left: pending(TimerDesk.read.left) }");
  const miss=run(["Example_pending_left"],1);
  assert.equal(miss.status,"unverified");
  assert.equal(miss.witnesses[0].execution.status,"unreplayed");
  assert.equal(miss.diagnostics[0].code,"E0828");
  save("office.gamma",machine.replace("Refused | Empty =>",'Refused => "no" Empty =>'));
  save("owner.policy",'contract { witness refused: view(v1) == "no" }');
  const no=run(["Example_refused"],1);
  assert.equal(no.witnesses[0].status,"refuted");
  assert.deepEqual(no.diagnostics.map(d=>d.code),["E0827"]);
});

test("compare the actual named result and every committed step to the exclusions",()=>{
  const observed={trace:[{state:"Open"},{state:"Done"}],result:"Done.Retry"};
  assert.equal(conflict(observed,{traceExclusions:["Done.Reject"]}),undefined);
  assert.equal(conflict(observed,{excludedStates:["Open"]}),"Open");
  assert.equal(conflict(observed,{excludedResults:["Done.Retry"]}),"Done.Retry");
});

test("a contradiction between the committed answer and an injected exclusion blocks ordinary verification",t=>{
  const {dir,save,run}=workspace(t);
  // Alter only the table supplied to the evidence worker in this test.
  // Keep the model, solver, build, run and database unchanged.
  save("node",`#!`+process.execPath+`
const { spawnSync } = require("node:child_process");
const args=process.argv.slice(2);
if (!args[0].endsWith("/witness-replay.mjs")) {
  const r=spawnSync(process.execPath,args,{stdio:"inherit"});
  process.exit(r.status ?? 1);
}
const task=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
task.witnesses[0].sourceCheck.excludedStates.push("Empty");
const r=spawnSync(process.execPath,args,{input:JSON.stringify(task),stdio:["pipe","inherit","inherit"]});
process.exit(r.status ?? 1);
`,0o755);
  const r=run([],1,[],{...process.env,PATH:dir+":"+process.env.PATH});
  assert.equal(r.status,"unverified");
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0829"]);
  const [wrong,right]=r.witnesses;
  assert.equal(wrong.execution.status,"disagreement");
  assert.equal(wrong.execution.conflict,"Empty");
  assert.equal(wrong.execution.observed.state,"Empty");
  assert.equal(right.execution.status,"replayed");
});

const dispatch = `if manual { send Desk.check(requested, timeout: 1s) enter Pending(manual) }
    else { send Desk.check(3, timeout: 1s) enter Pending(manual) }`;
const doors = `module Clearance
version 1
type Door = Nat where self > 0 && self <= 3
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending(Bool) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(manual: Bool) => { ${dispatch} }
  state Pending(manual) {
    on Desk.check::Released(actual) => {
      if actual != requested { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => enter Locked
  }
}
view v1 -> String { Pending(_) => "pending" Open => "open" Locked => "locked" }
contract { enforce same_door on Desk.check::Released(door, actual) => actual == door }`;

function clearance(t) {
  const {dir,save,run}=workspace(t);
  save("owner.policy",'contract { witness opens: view(v1) == "open" }');
  return (source,status=0,noSolver=false)=>{
    save("office.gamma",source);
    if (noSolver) save("z3","#!/bin/sh\nexit 127\n",0o755);
    const env=noSolver ? {...process.env,PATH:dir+":"+process.env.PATH} : process.env;
    const r=run(["Example_opens"],status,[],env);
    assert.deepEqual(r.diagnostics.map(d=>d.code),status ? ["E0828"] : []);
    assert.equal(r.witnesses[0].modelStatus,"reached");
    return r.witnesses[0].execution;
  };
}

test("the solver proposes inputs, only the corresponding live request can admit the answer",t=>{
  const run=clearance(t);
  const one=run(doors);
  assert.equal(one.status,"replayed");
  assert.ok(one.explored.admission>0 && one.explored.sqlite>0);
  assert.equal(one.inputs[0].init.manual,false);
  assert.notEqual(one.inputs[0].init.requested,3);
  assert.equal(one.inputs[1].event.payload,3);
  const both=run(doors.replace(dispatch,
    "send Desk.check(requested, timeout: 1s) send Desk.check(3, timeout: 1s) enter Pending(manual)"));
  assert.deepEqual(both.inputs[1].event,{kind:"Desk.check::Released",payload:3,attemptId:2,claimGen:1});
  assert.equal(both.observed.state,"Open");
  assert.equal(both.proof.holds,true);

  // The independent choice of a possible send can fit the guard. The
  // actual command on the manual route always carries the requested door.
  const wrong=run(doors.replace("if actual != requested","if manual && actual != requested"),1);
  assert.ok(wrong.admission.explored.satisfiable>0);
  assert.equal(wrong.status,"unreplayed");
  assert.ok(wrong.gaps.includes("ContractError"));
  assert.equal(wrong.explored.sqlite,0);
  assert.equal(wrong.proof,undefined);
});

test("solve a joint start and reply after ordinary examples, retaining the original alternative and blocking a missing solver",t=>{
  const run=clearance(t);
  const other=run(doors.replace("::TimedOut => enter Locked","::TimedOut => enter Open"));
  assert.equal(other.status,"other-execution");
  assert.equal(other.inputs[1].event.kind,"Desk.check::TimedOut");
  assert.equal(other.admission,undefined);
  const text=doors.replace("Nat where self > 0 && self <= 3","String").replace("check(3,", 'check("gate",')
    .replace("if actual != requested",'if actual != "gate"')
    .replace("=> actual == door",'=> actual == "other" && requested == "sector-3"');
  const exact=run(text);
  assert.ok(exact.explored.admission>0 && exact.explored.sqlite>0);
  assert.equal(exact.inputs[0].init.requested,"sector-3");
  assert.equal(exact.inputs[1].event.payload,"other");
  assert.equal(exact.observed.state,"Open");
  const absent=run(text,1,true);
  assert.equal(absent.status,"unreplayed");
  assert.equal(absent.proof,undefined);
});
