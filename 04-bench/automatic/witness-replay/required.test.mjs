// The example gate is existential. It can pass on a different execution
// of the original formula, never on an empty search or a model path alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { conflict } from "../../../compiler/bin/model/witness-store.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../../compiler/bin/model/induction.mjs";
import { initialRequest } from "../../../compiler/bin/model/request-alternatives.mjs";
import { ContractError, createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";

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

const opening='contract { witness opens: view(v1) == "open" }';
const limited=doors.replace("if actual != requested","if manual && actual != requested");
const event=(source,name,action)=>source.replace("states v1","event { "+name+" }\nstates v1")
  .replace("state Pending(manual) {","state Pending(manual) {\n    "+action);

function clearance(t) {
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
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
  // No pair of bits reveals the parity of all three. This stays open
  // even when several equalities or inequalities can be used together.
  const parity=event(limited,"Edit","on Edit => stay Pending(p with { manual:(p.a != p.b) != p.c })")
    .replace("states v1","type Bits { manual: Bool, a: Bool, b: Bool, c: Bool }\nstates v1")
    .replace("Pending(Bool)","Pending(Bits)").replace("state Pending(manual)","state Pending(p)")
    .replace("init(manual: Bool)","init(manual: Bool, a: Bool, b: Bool)")
    .replaceAll("enter Pending(manual)","enter Pending(Bits { manual:manual, a:a, b:b, c:(manual != a) != b })")
    .replace("if manual && actual","if p.manual && actual");
  const wrong=run(parity,1);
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

test("the same launch chose the request and the saved flag, including after a reclaim",async t=>{
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
  save("office.gamma",event(limited,"Knock","ignore Knock"));
  const r=run(["Reach_opens"],1,["--out","archive"]);
  const [w]=r.witnesses;
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0827"]);
  assert.deepEqual([w.status,w.modelStatus],["refuted","reached"]);
  assert.deepEqual(w.sourceCheck.assumedRules,["same_door"]);
  const archive=f=>readFileSync(join(dir,"archive",f),"utf8");
  const proof=JSON.parse(archive("witness-states.json"));
  const {initial}=proof.admissions.sites[0];
  assert.deepEqual(initial.fields,["saved"]);
  assert.deepEqual(initial.exits.map(x=>x.exit),[1,2]);
  const smt=archive(proof.proof.file);
  const solve=input=>spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  // Break only the link from the saved flag back to the earlier decision.
  const [,saved]=smt.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; [^\n]*?(x\d+)=saved\b/);
  assert.equal(solve(smt.replaceAll(new RegExp("\\(= "+saved+" x\\d+\\)","g"),"true")),"sat\nsat");

  const file=join(dir,"office.gamma");
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  for (const manual of [false,true]) {
    const dbPath=join(dir,String(manual)+".db");
    for (const generation of [1,2]) {
      const db=new SqliteGammaStore({dbPath,bootId:"boot-"+generation,nowMs:()=>0});
      try {
        const runner=createRunner(m,db,{execEmit:assert.fail,execSend(cmd) {
          assert.deepEqual([cmd.attemptId,cmd.claimGen,cmd.payload.door],[1,generation,manual?1:3]);
          return {tag:"Released",value:generation===1 ? 2 : cmd.payload.door};
        }});
        if (generation===1) {
          runner.create("id",{manual,requested:1});
          db.dispatchEvent(m,"id",{kind:"Knock"});
          await assert.rejects(runner.pump("id"),ContractError);
          assert.deepEqual(db.getState("id").state,{tag:"Pending",value:manual});
        } else {
          assert.equal((await runner.pump("id")).abandonedRecovered,1);
          assert.equal(db.getState("id").state.tag,"Locked");
        }
      } finally { db.close(); }
    }
  }

  const p=inductionPlan(gamma,file);
  assert.equal(initialRequest(p).state,"Pending");
  const stale=structuredClone(p);
  stale.handlers[0].routes[0].updates.saved="false";
  assert.throws(()=>initialRequest(stale),/changed effects/);
  p.assignments.checked--;
  assert.equal(initialRequest(p),undefined);
});

test("the initial command cannot stand in for replacements, other paths or concurrent sends",t=>{
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
  const simple=limited.replace("check(3,","check(2,");
  const fresh="send Desk.check(2,timeout:1s) enter Pending(true)";
  const second=event(simple,"Commit","ignore Commit")
    .replace("states v1 {","states v1 { Before")
    .replace("check(2, timeout: 1s) enter Pending(manual)","check(2, timeout: 1s) enter Before")
    .replace("state Pending(manual)",`state Before {
    on Commit => { ${fresh} }
    on Desk.check::Released(_) => enter Locked
    on Desk.check::TimedOut => enter Locked
  }
  state Pending(manual)`)
    .replace("Pending(_) =>",'Before => "before" Pending(_) =>');
  const cancel=simple.replace("states v1","type Choice { manual: Bool, slot: AttemptId }\nevent { Revise }\nstates v1")
    .replace("Pending(Bool)","Pending(Choice)").replaceAll("send Desk.check(","let id = send Desk.check(")
    .replaceAll("enter Pending(manual)","enter Pending(Choice { manual: manual, slot: id })")
    .replace("state Pending(manual) {",`state Pending(c) {
    on Revise => {
      cancel c.slot
      let next = send Desk.check(2, timeout: 1s)
      enter Pending(Choice { manual: true, slot: next })
    }`).replace("if manual &&","if c.manual &&");
  const concurrent=simple.replace("send Desk.check(requested, timeout: 1s)",
    "send Desk.check(requested, timeout: 1s) send Desk.check(2, timeout: 1s)");
  const trials=[
    [event(simple,"Reset","on Reset => { "+fresh+" }"),2],
    [event(simple,"Swap","on Swap => stay Pending(true)"),1],
    [second,2],[cancel,2],[concurrent,2],
  ];
  for (const [i,[code,attempt]] of trials.entries()) {
    save("office.gamma",code);
    const [w]=run(["Example_opens"],0,["--out","trial"+i]).witnesses;
    assert.equal(w.execution.observed.state,"Open");
    assert.equal(w.execution.inputs.at(-1).event.attemptId,attempt);
    const table=JSON.parse(readFileSync(join(dir,"trial"+i,"witness-states.json"),"utf8"));
    assert.ok(table.admissions.sites.every(s=>!s.initial));
  }
  save("office.gamma",cancel.replace("enter Pending(Choice { manual: true","stay Pending(Choice { manual: true"));
  assert.ok(run(["Reach_opens"],1).diagnostics.some(d=>d.code==="E0813"));
  save("office.gamma",limited.replace("on Desk.check::TimedOut => enter Locked","ignore Desk.check::TimedOut"));
  assert.ok(run(["Reach_opens"],1).diagnostics.some(d=>d.code==="E0807"));
});

const checked=limited.replace("check(3,","check(2,");
const change=code=>event(checked,"Edit","on Edit => "+code);

test("an accepted reply cannot open immediately or after any number of edits clearing the flag",t=>{
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
  const clears=change("stay Pending(false)");
  save("office.gamma",clears);
  const r=run(["Reach_opens"],1,["--out","proof"]);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0827"]);
  const [w]=r.witnesses;
  assert.deepEqual([w.modelStatus,w.status,w.sourceCheck.assumedRules],["reached","refuted",["same_door"]]);
  const read=f=>readFileSync(join(dir,"proof",f),"utf8");
  const table=JSON.parse(read("witness-states.json"));
  const [site]=table.admissions.sites;
  assert.equal(site.initial,undefined);
  assert.equal(site.live.issued.length,2);
  assert.deepEqual(site.live.stays.map(s=>s.event),["Edit"]);
  assert.deepEqual(site.live.blocked.map(b=>b.to),["Open"]);
  const smt=read(table.proof.file);
  const solve=input=>spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  // Either missing the saved value on issue or enabling the exit
  // during a later edit must independently invalidate the certificate.
  const [,flag]=smt.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; [^\n]*?x(\d+)=saved\b/);
  const unlinked=smt.replaceAll(new RegExp("\\(= xorigin\\d+_"+flag+" xorigin\\d+_\\d+\\)","g"),"true");
  assert.equal(solve(unlinked),"sat\nsat");
  const field="(= xafter_"+flag+" ";
  assert.equal(solve(smt.replace(field+"false)",field+"true)")),"sat\nsat");

  save("office.gamma",clears.replace("::TimedOut => enter Locked","::TimedOut => enter Open"));
  const other=run(["Example_opens"],0).witnesses[0];
  assert.equal(other.sourceCheck.status,"not-excluded");
  assert.equal(other.execution.inputs.at(-1).event.kind,"Desk.check::TimedOut");
});

test("all retries and simultaneous attempts must establish the same disabled exit",t=>{
  const {save,run}=workspace(t);
  save("owner.policy",opening);
  const retry=body=>checked.replace("::TimedOut => enter Locked","::TimedOut => { "+body+" }");
  const issuer="send Desk.check(requested, timeout: 1s)";
  const pair=checked.replace(issuer,issuer+" "+issuer);
  for (const source of [retry(dispatch.replace("check(3,","check(2,")),pair,change("enter Pending(true)")]) {
    save("office.gamma",source);
    assert.deepEqual(run(["Reach_opens"],1).diagnostics.map(d=>d.code),["E0827"]);
  }
  save("office.gamma",retry("send Desk.check(2, timeout: 1s) enter Pending(true)"));
  const example=run(["Example_opens"],0).witnesses[0].execution;
  assert.deepEqual(example.inputs.slice(1).map(i=>i.event.attemptId),[1,2]);
  assert.equal(example.observed.state,"Open");
});

test("a swap can preserve the decision even when neither individual saved field survives",t=>{
  const {save,run}=workspace(t);
  save("owner.policy",opening);
  const swapped=change("stay Pending(Pair { rear:p.front, front:p.rear })")
    .replace("states v1","type Pair { front: Nat, rear: Nat }\nstates v1")
    .replace("Pending(Bool)","Pending(Pair)").replace("state Pending(manual)","state Pending(p)")
    .replace("enter Pending(manual)","enter Pending(Pair { front:1, rear:1 })")
    .replace("enter Pending(manual)","enter Pending(Pair { front:1, rear:2 })")
    .replace("if manual && actual","if p.front == p.rear && actual");
  save("office.gamma",swapped);
  assert.equal(run(["Reach_opens"],1).diagnostics[0].code,"E0827");
  save("office.gamma",swapped.replace("front:p.rear","front:p.front"));
  const real=run(["Example_opens"],0).witnesses[0].execution;
  assert.equal(real.inputs[1].event.kind,"Edit");
  assert.equal(real.inputs[2].event.attemptId,1);
});

test("the intervening caller supplies its own clock and payload",async t=>{
  const {save,dir,run}=workspace(t);
  save("owner.policy",opening);
  const clock=change("stay Pending(now == 0)").replace("if manual && actual","if manual && now >= 1 && actual");
  const body=change("stay Pending(revision == 1)").replace("event { Edit }","event { Edit(Door) }")
    .replace("on Edit =>","on Edit(revision) =>");
  for (const code of [clock,body]) {
    save("office.gamma",code);
    assert.equal(run(["Reach_opens"],0).witnesses[0].sourceCheck.status,"not-excluded");
    const {bindings:{clearanceMachine:m}}=await compile(gamma,join(dir,"office.gamma"));
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>now});
    try {
      db.createInstance(m,"id",{requested:1,manual:false});
      const [{attemptId,claimGen}]=db.claimPendingOutbox("id",now,m.protocol.command);
      db.dispatchEvent(m,"id",code===clock?{kind:"Edit"}:{kind:"Edit",payload:1});
      now=1;
      const step=db.dispatchEvent(m,"id",{kind:"Desk.check::Released",attemptId,claimGen,payload:2});
      assert.equal(step.state.tag,"Open");
    } finally { db.close(); }
  }
});

test("a different schedule can establish the example, only when the complete witness holds",t=>{
  const {save,run}=workspace(t);
  const clock=change("stay Pending(now == 0)").replace("if manual && actual","if manual && now == 1 && actual");
  save("office.gamma",clock);
  save("owner.policy",opening);
  const [w]=run(["Example_opens"],0).witnesses;
  const e=w.execution,{other,explored,limits}=e.admission;
  assert.equal(e.status,"other-execution");
  assert.deepEqual(w.trace.map(s=>s.event),["init","Desk.check::Released"]);
  assert.deepEqual(e.inputs.map(i=>[i.atMs,i.event?.kind]),[[0,undefined],[0,"Edit"],[1,"Desk.check::Released"]]);
  assert.equal(e.proof.holds,true);
  assert.equal(e.inputs[0].init.manual,false);
  assert.equal(e.inputs[2].event.payload,2);
  assert.equal(e.inputs[2].event.attemptId,1);
  assert.ok(other.explored.assignments>0 && e.explored.sqlite>0);
  assert.ok(explored.paths+other.explored.paths<=limits.paths);
  assert.ok(explored.assignments+other.explored.assignments<=limits.assignments);
  assert.ok(e.explored.admission<=limits.attempts && e.explored.sqlite<=e.bounds.sqlite);

  save("owner.policy",opening.replace('"open"', '"open" && !seen(Edit)'));
  const miss=run(["Example_opens"],1);
  assert.deepEqual(miss.diagnostics.map(d=>d.code),["E0828"]);
  const failure=miss.witnesses[0].execution;
  assert.equal(failure.status,"unreplayed");
  assert.ok(failure.admission.other.explored.assignments>0);
  assert.equal(failure.explored.sqlite,0);

  save("owner.policy",opening);
  save("office.gamma",clock.replace("stay Pending(now == 0)",
    "{ send Desk.check(2, timeout: 1s) enter Pending(now == 0) }"));
  const replacement=run(["Example_opens"],0).witnesses[0].execution;
  assert.equal(replacement.status,"other-execution");
  assert.equal(replacement.inputs[2].event.attemptId,2);
  assert.deepEqual(replacement.rows.map(r=>r.status),["Cancelled","Settled"]);
});

test("a repeated edit can establish an example beyond six steps, up to the replay bound",async t=>{
  const {dir,save,run}=workspace(t);
  const threshold=n=>change("stay Pending(count + 1)")
    .replace("Pending(Bool)","Pending(Nat)").replace("state Pending(manual)","state Pending(count)")
    .replace("init(manual: Bool)","init()").replace(dispatch.replace("check(3,","check(2,"),
      "send Desk.check(2, timeout: 1s) enter Pending(0)")
    .replace("if manual && actual","if count == "+n+" && now == 1 && actual");
  save("owner.policy",opening);
  save("office.gamma",threshold(4));
  const reached=run(["Example_opens"],0).witnesses[0].execution;
  assert.equal(reached.status,"other-execution");
  assert.equal(reached.inputs.length,6);
  assert.equal(reached.admission.repeated,undefined);
  for (const n of [5,31]) {
    save("office.gamma",threshold(n));
    const r=run(["Example_opens"],n===5?0:1);
    const [w]=r.witnesses,e=w.execution;
    assert.deepEqual(w.trace.map(s=>s.event),["init","Desk.check::Released"]);
    const {explored,limits,other,repeated}=e.admission;
    assert.equal(limits.steps,6);
    assert.equal(repeated.limits.steps,e.bounds.steps);
    assert.ok(explored.paths+other.explored.paths+repeated.explored.paths<=limits.paths);
    assert.ok(explored.assignments+other.explored.assignments+repeated.explored.assignments<=limits.assignments);
    assert.ok(e.explored.admission<=limits.attempts && e.explored.sqlite<=e.bounds.sqlite);
    if (n===5) {
      assert.equal(e.status,"other-execution");
      assert.deepEqual(e.inputs.map(i=>i.event?.kind),[undefined,...Array(n).fill("Edit"),"Desk.check::Released"]);
      assert.equal(e.inputs.at(-1).atMs,1);
      assert.equal(e.inputs.at(-1).event.payload,2);
      assert.equal(e.rows[0].status,"Settled");
      assert.equal(e.proof.holds,true);
    } else {
      assert.deepEqual(r.diagnostics.map(d=>d.code),["E0828"]);
      assert.ok(e.gaps.includes("steps") && e.gaps.includes("no repeated prefix"));
      assert.equal(e.explored.sqlite,0);
    }
    // The same independent SQLite execution works at BOTH lengths.
    const {bindings:{clearanceMachine:m}}=await compile(gamma,join(dir,"office.gamma"));
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"longer",nowMs:()=>now});
    try {
      db.createInstance(m,"id",{requested:1});
      const [{attemptId,claimGen}]=db.claimPendingOutbox("id",now,m.protocol.command);
      for (let i=0;i<n;i++) db.dispatchEvent(m,"id",{kind:"Edit"});
      now=1;
      const step=db.dispatchEvent(m,"id",{kind:"Desk.check::Released",attemptId,claimGen,payload:2});
      assert.equal(step.state.tag,"Open");
    } finally { db.close(); }
  }

  save("office.gamma",threshold(5));
  save("owner.policy",opening.replace('"open"', '"open" && !seen(Edit)'));
  const denied=run(["Example_opens"],1);
  assert.deepEqual(denied.diagnostics.map(d=>d.code),["E0828"]);
  const attempt=denied.witnesses[0].execution;
  assert.ok(attempt.admission.repeated.explored.assignments>0);
  assert.equal(attempt.explored.sqlite,0);
});

test("a live reply can use a second field only after establishing and preserving the relation",t=>{
  const {dir,save,run}=workspace(t);
  const mirror=change("stay Pending(p with { manual:p.copy })")
    .replace("states v1","type Pair { manual: Bool, copy: Bool }\nstates v1")
    .replace("Pending(Bool)","Pending(Pair)").replace("state Pending(manual)","state Pending(p)")
    .replaceAll("enter Pending(manual)","enter Pending(Pair { manual:manual, copy:manual })")
    .replace("if manual && actual","if p.manual && actual");
  save("owner.policy",opening);
  const prove=(source,op,dirName)=>{
    save("office.gamma",source);
    const r=run(["Reach_opens"],1,["--out",dirName]);
    assert.deepEqual(r.diagnostics.map(d=>d.code),["E0827"]);
    const read=f=>readFileSync(join(dir,dirName,f),"utf8");
    const table=JSON.parse(read("witness-states.json"));
    const [goal]=table.admissions.sites[0].live.blocked;
    assert.equal(goal.to,"Open");
    assert.equal(goal.support.op,op);
    assert.match(goal.scope,/same reply, clock and context/);
    assert.deepEqual([goal.support.a,goal.support.b].sort(),["saved.copy","saved.manual"]);
    return read(table.proof.file);
  };
  const smt=prove(mirror,"==","same");
  const solve=input=>spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  const [,copy]=smt.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; [^\n]*?x(\d+)=saved\.copy/);
  // Corrupt only the backup. The immediate outcome is still disabled.
  const unlinked=smt.replaceAll(new RegExp("\\(= xorigin\\d+_"+copy+" xorigin\\d+_\\d+\\)","g"),"true");
  assert.equal(solve(unlinked),"sat\nsat");
  const lost=smt.replace(new RegExp("\\(= xafter_"+copy+" xchange_\\d+\\)"),"true");
  assert.equal(solve(lost),"sat\nsat");
  prove(mirror.replaceAll("copy:manual","copy:manual == false")
    .replace("manual:p.copy","manual:p.copy == false"),"!=","inverted");
  // The copy can become wrong after an edit on the branch that issued
  // the requested door. No saved state on that branch can make the
  // accepted answer different from the request. A different hypothetical
  // receipt cannot stand in for this one.
  const scoped=prove(mirror.replace("manual:p.copy","manual:p.copy, copy:false"),"==","scoped");
  const [,input]=scoped.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; [^\n]*?x(\d+)=input\b/);
  assert.equal(solve(scoped),"sat\nunsat");
  assert.equal(solve(scoped.replace("(= x"+input+" xfinal_"+input+")","true")),"sat\nsat");
  for (const [bad,n] of [[mirror.replaceAll("copy:manual","copy:true"),1],
                          [mirror.replace("manual:p.copy","manual:p.copy, copy:true"),2]]) {
    save("office.gamma",bad);
    const e=run(["Example_opens"],0).witnesses[0].execution;
    assert.equal(e.observed.state,"Open");
    assert.equal(e.inputs.filter(i=>i.event?.kind==="Edit").length,n);
    assert.equal(e.inputs.at(-1).event.attemptId,1);
  }
});

test("two fields must agree together, even after misleading equalities disappear",t=>{
  const {dir,save,run}=workspace(t);
  const source=change("stay Pending(p with { manual:p.copy || p.backup, stage1:true, stage2:p.stage1 })")
    .replace("states v1","type Pair { manual: Bool, copy: Bool, backup: Bool, stage1: Bool, stage2: Bool }\nstates v1")
    .replace("Pending(Bool)","Pending(Pair)").replace("state Pending(manual)","state Pending(p)")
    .replaceAll("enter Pending(manual)",
      "enter Pending(Pair { manual:manual, copy:manual, backup:manual, stage1:manual, stage2:manual })")
    .replace("if manual && actual","if p.manual && actual");
  save("owner.policy",opening);
  save("office.gamma",source);
  assert.deepEqual(run(["Reach_opens"],1,["--out","many"]).diagnostics.map(d=>d.code),["E0827"]);
  const read=f=>readFileSync(join(dir,"many",f),"utf8");
  const table=JSON.parse(read("witness-states.json"));
  const [goal]=table.admissions.sites[0].live.blocked;
  assert.equal(goal.pruningRounds,3);
  assert.equal(goal.supportingFacts.length,3);
  assert.ok(goal.supportingFacts.every(f=>f.op==="==" && !f.a.includes("stage") && !f.b.includes("stage")));
  const smt=read(table.proof.file);
  const solve=s=>spawnSync("z3",["-in","-smt2","-T:8"],{input:s,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  // Change only the link for one partner in the final joint check.
  const [,backup]=smt.match(/; Pending on Desk\.check::Released -> Open at L\d+\n; [^\n]*?x(\d+)=saved\.backup/);
  const lost=smt.replace(new RegExp("\\(= xafter_"+backup+" xchange_\\d+\\)"),"true");
  assert.equal(solve(lost),"sat\nsat");

  for (const [bad,edits] of [[source.replaceAll("backup:manual","backup:true"),1],
    [source.replace("manual:p.copy || p.backup","manual:p.copy || p.backup || p.stage2"),3]]) {
    save("office.gamma",bad);
    const e=run(["Example_opens"],0).witnesses[0].execution;
    assert.equal(e.observed.state,"Open");
    assert.equal(e.inputs.filter(i=>i.event?.kind==="Edit").length,edits);
    assert.equal(e.inputs.at(-1).event.attemptId,1);
  }
});

test("a stored field can agree with the original caller argument across edits",t=>{
  const {dir,save,run}=workspace(t);
  const saved=change("stay Pending(p with { manual:p.manual || p.copy != requested })")
    .replace("states v1","type Pair { manual: Bool, copy: Door }\nstates v1")
    .replace("Pending(Bool)","Pending(Pair)").replace("state Pending(manual)","state Pending(p)")
    .replaceAll("enter Pending(manual)","enter Pending(Pair { manual:manual, copy:requested })")
    .replace("if manual && actual","if p.manual && actual");
  save("owner.policy",opening);
  for (const [source,value] of [[saved,"2"],[saved.replace("Nat where self > 0 && self <= 3","String")
      .replace("check(2,", 'check("annex",'),'"annex"']]) {
    save("office.gamma",source);
    const out=value==="2"?"numbers":"text";
    assert.deepEqual(run(["Reach_opens"],1,["--out",out]).diagnostics.map(d=>d.code),["E0827"]);
    const table=JSON.parse(readFileSync(join(dir,out,"witness-states.json"),"utf8"));
    assert.deepEqual(table.admissions.sites[0].live.blocked[0].support,
      {a:"saved.copy",op:"==",b:"start.requested"});
    save("office.gamma",source.replaceAll("copy:requested","copy:"+value));
    const e=run(["Example_opens"],0).witnesses[0].execution;
    assert.equal(e.observed.state,"Open");
    assert.equal(e.inputs[1].event.kind,"Edit");
    assert.equal(e.inputs[2].event.payload,JSON.parse(value));
  }
});

const twoDesks=shared=>`module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
external Desk {
  ${shared?"":"send readonly badge(code: Door, timeout: Duration) -> Ready(Door) | TimedOut"}
  send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut
}
event { Edit }
states v1 { Identification(Bool) Pending(Bool) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(manual: Bool) => {
    ${shared?"send Desk.check(2, timeout: 1s) send Desk.check(2, timeout: 1s)":"send Desk.badge(requested, timeout: 1s)"}
    enter Identification(manual)
  }
  state Identification(manual) {
    ignore Edit
    on ${shared?"Desk.check::Released":"Desk.badge::Ready"}(value) => { ${dispatch.replace("check(3,","check(2,")} }
    on ${shared?"Desk.check":"Desk.badge"}::TimedOut => enter Locked
  }
  state Pending(manual) {
    on Edit => stay Pending(false)
    on Desk.check::Released(actual) => {
      if manual && actual != requested { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => enter Locked
  }
}
view v1 -> String { Identification(_) => "id" Pending(_) => "pending" Open => "open" Locked => "locked" }
contract {
  ${shared?"":"enforce same_badge on Desk.badge::Ready(code, actual) => actual == code"}
  enforce same_door on Desk.check::Released(door, actual) => actual == door
}`;

test("a checked first call retains its own proof without hiding the later one",t=>{
  const {dir,save,run}=workspace(t);
  const source=twoDesks(false);
  save("owner.policy",opening);
  for (const checked of [false,true]) {
    const out=checked?"both":"last";
    save("office.gamma",checked?source:source.replace(/enforce same_badge[^\n]*/,""));
    assert.deepEqual(run(["Reach_opens"],1,["--out",out]).diagnostics.map(d=>d.code),["E0827"]);
    const {sites}=JSON.parse(readFileSync(join(dir,out,"witness-states.json"),"utf8")).admissions;
    assert.equal(sites.some(s=>s.initial?.operation==="Desk.badge"),checked);
    assert.equal(sites.find(s=>s.from==="Pending").live.blocked[0].to,"Open");
  }
  save("office.gamma",source.replace("stay Pending(false)","stay Pending(true)"));
  const e=run(["Example_opens"],0).witnesses[0].execution;
  assert.deepEqual(e.inputs.slice(1).map(i=>i.event.kind),["Desk.badge::Ready","Edit","Desk.check::Released"]);
  assert.equal(e.inputs.at(-1).event.attemptId,2);
});

test("the same operation issued into a different state cannot survive enter",async t=>{
  const {dir,save,run}=workspace(t);
  const source=twoDesks(true);
  save("owner.policy",opening);
  save("office.gamma",source);
  assert.deepEqual(run(["Reach_opens"],1,["--out","proof"]).diagnostics.map(d=>d.code),["E0827"]);
  const {sites}=JSON.parse(readFileSync(join(dir,"proof","witness-states.json"),"utf8")).admissions;
  const {live}=sites.find(s=>s.from==="Pending");
  assert.deepEqual(live.otherDestinations,["Identification"]);
  assert.deepEqual(live.issued.map(s=>s.from),["Identification","Identification"]);
  // Mutant store persists an enter as a stay. Attempt 2 could then
  // open the door even though the new decision issued the right call.
  class RetainsSibling extends SqliteGammaStore {
    persistTransitionInTx(id,schema,prior,unused,step,...rest) {
      if (step.nextState.tag==="Pending") step={...step,entered:false};
      super.persistTransitionInTx(id,schema,prior,unused,step,...rest);
    }
  }
  const {bindings:{clearanceMachine:m}}=await compile(gamma,join(dir,"office.gamma"));
  for (const Store of [SqliteGammaStore,RetainsSibling]) {
    const db=new Store({dbPath:":memory:",bootId:"state",nowMs:()=>0});
    try {
      db.createInstance(m,"id",{manual:true,requested:1});
      const [first,old]=db.claimPendingOutbox("id",0,m.protocol.command);
      const release=({attemptId,claimGen})=>db.dispatchEvent(m,"id",
        {kind:"Desk.check::Released",attemptId,claimGen,payload:2});
      assert.equal(release(first).state.tag,"Pending");
      const [current]=db.claimPendingOutbox("id",0,m.protocol.command);
      assert.deepEqual([current.attemptId,current.payload.door],[3,1]);
      assert.equal(db.ownsClaim(old),Store===RetainsSibling);
      release(old);
      assert.equal(db.getState("id").state.tag,Store===RetainsSibling?"Open":"Pending");
    } finally { db.close(); }
  }
  // A sibling issued during the handoff is live, even though the old
  // state ran the issuing code. It supplies the adverse answer.
  const request="send Desk.check(requested, timeout: 1s)";
  save("office.gamma",source.replace(request,request+" send Desk.check(2, timeout: 1s)"));
  const e=run(["Example_opens"],0).witnesses[0].execution;
  assert.equal(e.inputs.at(-1).event.attemptId,4);
  assert.equal(e.observed.state,"Open");
});

const copiedRetry=`module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
type Selection { manual: Bool, original: Door }
event { Edit }
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending(Selection) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(manual: Bool) => {
    if manual { send Desk.check(requested, timeout: 1s) enter Pending(Selection { manual:true, original:requested }) }
    else { send Desk.check(2, timeout: 1s) enter Pending(Selection { manual:false, original:2 }) }
  }
  state Pending(p) {
    on Edit => stay Pending(p)
    on Desk.check::Released(actual) => {
      if p.manual && actual != requested { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => {
      if p.manual { send Desk.check(p.original, timeout: 1s) enter Pending(p) }
      else { send Desk.check(2, timeout: 1s) enter Pending(p) }
    }
  }
}
view v1 -> String { Pending(_) => "pending" Open => "open" Locked => "locked" }
contract { enforce same_door on Desk.check::Released(door, actual) => actual == door }`;

test("a retry may copy the original value only on the branch that needs it",t=>{
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
  for (const copy of [false,true]) {
    const out=copy?"always":"sometimes";
    save("office.gamma",copy?copiedRetry.replace("original:2","original:requested"):copiedRetry);
    assert.deepEqual(run(["Reach_opens"],1,["--out",out]).diagnostics.map(d=>d.code),["E0827"]);
    const read=f=>readFileSync(join(dir,out,f),"utf8");
    const table=JSON.parse(read("witness-states.json"));
    const [goal]=table.admissions.sites[0].live.blocked;
    assert.deepEqual(goal.priorIssues.incoming.map(k=>k.event),
      [null,null,"Edit","Desk.check::TimedOut","Desk.check::TimedOut"]);
    assert.equal(table.states.find(s=>s.tag==="Pending").facts.some(f=>f.a==="saved.original" &&
      f.op==="==" && f.b==="start.requested"),copy);
    const smt=read(table.proof.file);
    const solve=s=>spawnSync("z3",["-in","-smt2","-T:8"],{input:s,encoding:"utf8"}).stdout.trim();
    assert.equal(solve(smt),"sat\nunsat");
    // Break the state written at launch, then the state left by a retry.
    const lostStart=smt.replace(/(\(= xorigin\d+_\d+ true\) )\(= xorigin\d+_\d+ xchange_\d+\)/,"$1true");
    assert.equal(solve(lostStart),"sat\nsat");
    const [,original]=smt.match(/; Pending on Desk\.check::TimedOut -> Pending at L\d+\n; [^\n]*?x(\d+)=saved\.original/);
    const lostRetry=smt.replace(new RegExp("\\(= xretry\\d+_\\d+ xchange_"+original+"\\)"),"true");
    assert.equal(solve(lostRetry),"sat\nsat");
  }
  const wrong="Pending(p with { original:2 })";
  for (const [source,id] of [
    [copiedRetry.replace("original:requested","original:2"),2],
    [copiedRetry.replace("stay Pending(p)","stay "+wrong),2],
    [copiedRetry.replace("enter Pending(p)","enter "+wrong),3],
  ]) {
    save("office.gamma",source);
    const e=run(["Example_opens"],0).witnesses[0].execution;
    assert.equal(e.observed.state,"Open");
    assert.equal(e.inputs.at(-1).event.attemptId,id);
    assert.equal(e.inputs.at(-1).event.payload,2);
  }
});

test("an oversized retry proof keeps the command link unconfirmed",t=>{
  const {save,run}=workspace(t);
  const tree=(lo,n)=>{
    if (n===1) return "stay Pending(p)";
    const a=Math.floor(n/2);
    return "if bit < "+(lo+a)+" { "+tree(lo,a)+" } else { "+tree(lo+a,n-a)+" }";
  };
  const expanded=n=>copiedRetry.replace("event { Edit }","event { Edit(Nat) }")
    .replace("on Edit => stay Pending(p)","on Edit(bit) => { "+tree(0,n)+" }");
  save("owner.policy",opening);
  save("office.gamma",expanded(28));
  assert.deepEqual(run(["Example_opens"],1).diagnostics.map(d=>d.code),["E0827"]);
  save("office.gamma",expanded(29));
  const r=run(["Example_opens"],1);
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0828"]);
  assert.equal(r.witnesses[0].sourceCheck.status,"not-excluded");
});

test("a cancelled call cannot protect the data used by a later resend",t=>{
  const {save,run}=workspace(t);
  save("owner.policy",opening);
  const reset=copiedRetry.replace("event { Edit }","event { Edit Resend }")
    .replace("on Edit => stay Pending(p)",`on Edit => enter Pending(p with { original:2 })
    on Resend => { send Desk.check(p.original, timeout: 1s) enter Pending(p) }`);
  const paused=reset.replace("Pending(Selection) terminal","Pending(Selection) Paused(Selection) terminal")
    .replace("on Edit => enter Pending(p with { original:2 })","on Edit => enter Paused(p)")
    .replace("state Pending(p) {",`state Paused(p) {
    ignore Edit
    on Resend => enter Pending(p with { original:2 })
  }
  state Pending(p) {`)
    .replace('Pending(_) => "pending"','Paused(_) => "paused" Pending(_) => "pending"');
  for (const code of [reset,paused]) {
    save("office.gamma",code);
    const e=run(["Example_opens"],0).witnesses[0].execution;
    assert.equal(e.observed.state,"Open");
    assert.equal(e.inputs.filter(i=>i.event?.kind==="Resend").length,code===reset?1:2);
    assert.deepEqual(e.rows.map(r=>r.status),["Cancelled","Settled"]);
  }
});

test("the saved validator at a retry must hold at launch and survive each edit",async t=>{
  const {dir,save,run}=workspace(t);
  const source=copiedRetry.replace("on Edit => stay Pending(p)",
    "on Edit => { if p.manual && p.original == 2 { stay Pending(p with { original:2 }) } "+
    "else { stay Pending(p with { original:1 }) } }");
  save("owner.policy",opening);
  save("office.gamma",source);
  const report=run(["Reach_opens"],1,["--out","types"]);
  assert.deepEqual(report.diagnostics.map(d=>d.code),["E0827"]);
  const read=f=>readFileSync(join(dir,"types",f),"utf8");
  const table=JSON.parse(read("witness-states.json"));
  const [goal]=table.admissions.sites[0].live.blocked;
  assert.equal(goal.priorIssues.validator.event,"Edit");
  const smt=read(table.proof.file);
  const solve=input=>spawnSync("z3",["-in","-smt2","-T:8"],{input,encoding:"utf8"}).stdout.trim();
  assert.equal(solve(smt),"sat\nunsat");
  // Remove only the obligation that connects the next validator to
  // the actual value written. Both proof corruptions must be visible.
  const [,field]=smt.match(/; Pending on Edit -> Pending at L\d+\n; [^\n]*?x(\d+)=saved\.original/);
  const start=smt.replace(new RegExp("\\(= xafter_"+field+" xchange_\\d+\\)"),"true");
  const changed=smt.replace("(= xafter_"+field+" 1)","true");
  assert.equal(solve(start),"sat\nsat");
  assert.equal(solve(changed),"sat\nsat");

  save("office.gamma",source.replace("stay Pending(p with { original:2 })","stay Pending(p with { original:1 })"));
  const e=run(["Example_opens"],0).witnesses[0].execution;
  assert.equal(e.observed.state,"Open");
  assert.deepEqual([e.inputs[0].init.requested,e.inputs.at(-1).event.attemptId,e.inputs.at(-1).event.payload],[2,2,1]);

  // Admit one more door. The otherwise unchanged update ceases to
  // preserve the requested door. Check it with a real third value.
  save("office.gamma",source.replace("self <= 2","self <= 3"));
  assert.equal(run(["Reach_opens"],0).witnesses[0].sourceCheck.status,"not-excluded");
  const {bindings:{clearanceMachine:m}}=await compile(gamma,join(dir,"office.gamma"));
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"wider",nowMs:()=>now});
  try {
    db.createInstance(m,"id",{manual:true,requested:3});
    const claim=()=>db.claimPendingOutbox("id",now,m.protocol.command)[0];
    const a=claim();
    db.dispatchEvent(m,"id",{kind:"Edit"});
    now=1000;
    db.dispatchEvent(m,"id",{kind:"Desk.check::TimedOut",attemptId:a.attemptId,claimGen:a.claimGen});
    const b=claim();
    assert.deepEqual([a.payload.door,b.payload.door],[3,1]);
    const step=db.dispatchEvent(m,"id",{kind:"Desk.check::Released",attemptId:b.attemptId,claimGen:b.claimGen,payload:1});
    assert.equal(step.state.tag,"Open");
  } finally { db.close(); }
});

test("an interrupted exclusion certificate remains unavailable on the original premises",t=>{
  const {dir,save,run}=workspace(t);
  save("owner.policy",opening);
  save("office.gamma",event(limited,"Knock","ignore Knock"));
  // Interrupt the very first certification after candidate discovery.
  // A retry would get a fully working solver and hide this interruption.
  save("z3",`#!/bin/sh
PATH=\${PATH#*:}
if [ "$1" != "-in" ]; then exec z3 "$@"; fi
query=$(cat)
case "$query" in
  *"Is there an abstract initial decision?"*)
    echo attempt >> "$TEST_LOG"
    if [ "$(wc -l < "$TEST_LOG")" -eq 1 ]; then exit 9; fi ;;
esac
printf '%s\\n' "$query" | z3 "$@"
`,0o755);
  const log=join(dir,"log");
  const r=run(["Reach_opens"],0,[],{...process.env,PATH:dir+":"+process.env.PATH,TEST_LOG:log});
  assert.equal(readFileSync(log,"utf8"),"attempt\n");
  assert.equal(r.witnesses[0].modelStatus,"reached");
  assert.equal(r.witnesses[0].sourceCheck?.status??"unavailable","unavailable");
});
