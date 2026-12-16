import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerExits } from "../../compiler/bin/model/caller-exits.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork,printLiveWork } from "../../compiler/bin/model/live-work.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-cycles-")),file=join(dir,"app.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,source);
  return {dir,file};
}
function replay(root,{proof,callers}) {
  const script=join(root,proof.file);
  assert.equal(proof.digest,hash(readFileSync(script)));
  assert.deepEqual(proof.expected,[...callers.map(()=>"sat"),"unsat"]);
  assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
}

// The bike owner and the person opening a job may differ.
const repair=stripped("04-bench/exp6-first-use/repairs/main.gamma")
  .replace("  Approve\n  Decline","  Decide { by: Text, accept: Bool }\n  Revise")
  .replace("bike: Text, problem: Text)","bike: Text, problem: Text, opened_by: Text)")
  .replaceAll("    ignore Approve\n    ignore Decline","    ignore Decide\n    ignore Revise")
  .replace(/    on Approve.*\n    on Decline.*\n/,`    on Revise => { enter Open(job with { estimateCents: None, changedAt: now }) }
    on Decide(e) => {
      if e.by == customer && e.by == opened_by {
        if e.accept { enter Approved(job with { changedAt: now }) }
        else { enter Declined(job with { changedAt: now }) }
      } else { stay AwaitingApproval(job) }
    }
`);
test("a quote can always be revised, yet nobody can approve or decline it",async t=>{
  for (const fixed of [false,true]) {
    const {dir,file}=setup(t,fixed?repair.replace("&&","||"):repair);
    const result=invoke(dir,bin,["review","app.gamma","--brief","--out","inspect"]);
    assert.equal(result.status,0,result.stdout+result.stderr);
    const {evidence:{current,currentExecutions:e}}=JSON.parse(readFileSync(join(dir,"inspect/report.json")));
    assert.equal(current.automatic.noTerminalRoute,null);
    assert.deepEqual(e.terminalCoverage.reached,["Declined","Finished"]);
    const waits=e.liveWork.callerExits;
    assert.equal(waits.status,"sampled");
    assert.ok(!waits.skipped.includes("TypeError"));
    assert.ok(waits.rows.every(r=>r.exit && !r.closed));
    if (fixed) assert.equal(waits.cycle,undefined);
    else {
      const claim=waits.cycle;
      assert.deepEqual(claim.condition,{a:"start.customer",b:"start.opened_by",op:"!="});
      assert.deepEqual(claim.sample.trace.map(s=>s.event),["init","Estimate","Revise"]);
      assert.deepEqual(claim.exit.trace.map(s=>s.event),["init","Estimate","Decide"]);
      assert.equal(claim.exit.before.context.customer,claim.exit.before.context.openedBy);
      assert.deepEqual(new Set(claim.callers),new Set(["Open.Estimate","AwaitingApproval.Decide","AwaitingApproval.Revise"]));
      replay(join(dir,"inspect/current"),claim);
      assert.match(result.stdout,/Open → AwaitingApproval → Open with start.customer ≠ start.opened_by/);
      assert.match(result.stdout,/no series of calls can leave these states/);
      assert.match(result.stdout,/Decide entered (Approved|Declined)/);
      const lines=[];
      printLiveWork(e.liveWork,{},line=>lines.push(line));
      assert.match(lines.join("\n"),/In one run with start.customer = start.opened_by, Decide entered/);
    }
    const {machine}=await enforcedProgram(bin,file,await enforcedProgram(bin,file));
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"quote",nowMs:()=>0});
    t.after(()=>db.close());
    const people=["Alice","Bao","Chris"];
    let n=0;
    for (const customer of people) for (const openedBy of people)
      for (const by of people) for (const accept of [true,false]) {
        const id=String(++n),call=event=>db.dispatchEvent(machine,id,event).state.tag;
        const allowed=fixed ? by===customer || by===openedBy : by===customer && by===openedBy;
        db.createInstance(machine,id,{customer,openedBy,bike:"road",problem:"brake"});
        for (const cents of [3500,3700,2650,2250]) {
          assert.equal(call({kind:"Estimate",payload:{cents}}),"AwaitingApproval");
          const next=call({kind:"Decide",payload:{by,accept}});
          if (allowed) {
            assert.equal(next,accept?"Approved":"Declined");
            if (accept) assert.equal(call({kind:"Finish",payload:{work:"pads"}}),"Finished");
            break;
          }
          assert.equal(next,"AwaitingApproval");
          assert.equal(call({kind:"Revise"}),"Open");
        }
      }
  }
});

const filing=`module Filing
version 1
event { Submit Revise Refile Decide { by: String } }
states v1 { Prepare(Nat) Review(Nat) Correct(Nat) terminal Done }
machine Filing(owner: String, opened_by: String) {
  init() => enter Prepare(0)
  state Prepare(n) {
    on Submit => enter Review(n)
    ignore Revise
    ignore Refile
    ignore Decide
  }
  state Review(n) {
    on Decide(e) => {
      if e.by == owner && e.by == opened_by { enter Done }
      else { stay Review(n) }
    }
    on Revise => enter Correct(n)
    ignore Submit
    ignore Refile
  }
  state Correct(n) {
    on Refile => enter Prepare(n + 1)
    ignore Revise
    ignore Submit
    ignore Decide
  }
}`;
const start=(openedBy="Bao")=>({init:{owner:"Alice",openedBy},atMs:0});
const call=(kind,payload)=>({event:{kind,...(payload && {payload})},atMs:0});
const round=[start(),call("Submit"),call("Revise"),call("Refile")];
const exit=[start("Alice"),call("Submit"),call("Decide",{by:"Alice"})];
async function sample(t,source,paths=[round,exit]) {
  const {dir,file}=setup(t,source),p=await program(bin,file),work=liveWork(bin,p);
  assert.equal(work.status,"proved",work.error);
  const waits=callerExits(p,work);
  for (const path of paths) {
    let frame;
    for (const [i,input] of path.entries()) {
      const next=advance(p,frame,input).frame;
      assert.ok(next);
      waits.observe(frame,next,path.slice(0,i+1));
      frame=next;
    }
  }
  const result=await waits.check(bin,file,dir);
  assert.equal(result.status,"sampled",result.error);
  if (result.cycle) replay(dir,result.cycle);
  return {file,...result};
}

test("an identical first round can lead to an exit five revisions later",async t=>{
  const a=await sample(t,filing);
  assert.deepEqual(a.cycle.tags,["Prepare","Review","Correct"]);
  assert.equal(a.cycle.sample.after.state.value,1);
  assert.equal((await sample(t,filing,[round])).cycle,undefined);
  const b=await sample(t,filing.replace("== opened_by","== opened_by || n >= 5"));
  assert.equal(b.cycle,undefined);
  assert.deepEqual(b.skipped,[]);
  const {machine}=await enforcedProgram(bin,b.file,await enforcedProgram(bin,b.file));
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"filing",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(machine,"job",round[0].init);
  const step=s=>db.dispatchEvent(machine,"job",s.event).state;
  for (let n=0;n<5;n++) {
    assert.equal(step(round[1]).tag,"Review");
    assert.equal(step(exit[2]).tag,"Review");
    assert.equal(step(round[2]).tag,"Correct");
    assert.equal(step(round[3]).value,n+1);
  }
  assert.equal(step(round[1]).tag,"Review");
  assert.equal(step(exit[2]).tag,"Done");
});

const remote=filing.replace("machine Filing",`external Desk {
  send readonly check(name: String, timeout: Duration) -> Answer | TimedOut
}
machine Filing`).replace("opened_by: String) {","opened_by: String) uses Desk {")
  .replace("init() => enter Prepare(0)","init() => { send Desk.check(opened_by, timeout: 10ms) enter Prepare(0) }")
  .replace("state Prepare(n) {","state Prepare(n) {\n    on Desk.check::{Answer | TimedOut} => stay Prepare(n)");
test("the whole round and the exit must be live examples under the actual guards",async t=>{
  const timeout={event:{kind:"Desk.check::TimedOut",attemptId:1,claimGen:1},atMs:0};
  const paths=[round,exit].map(([init,...calls])=>[init,timeout,...calls]);
  const a=await sample(t,remote,paths);
  assert.deepEqual(a.cycle.sample.trace.map(s=>s.atMs),[0,10,10,10,10]);
  for (const person of ["Alice","Bao"]) {
    const b=await sample(t,remote+'\ncontract { enforce name_ok on Desk.check(name) => name != "'+person+'" }',paths);
    assert.equal(b.cycle,undefined);
    assert.match(b.skipped.join(" "),/name_ok|ContractError/);
  }
  const send=remote.replace("on Submit => enter Review(n)",`on Submit => {
      if n == 31415 { send Desk.check(owner, timeout: 1s) stay Prepare(n) }
      else { enter Review(n) }
    }`);
  assert.equal((await sample(t,send,paths)).cycle,undefined);
  assert.equal((await sample(t,filing.replace("ignore Decide","defer Decide"))).cycle,undefined);
});

test("a single flag and a comparison between start values both suffice",async t=>{
  function probe(decl,predicate,left,right) {
    const source=filing.replace("owner: String, opened_by: String",decl)
      .replace("e.by == owner && e.by == opened_by",predicate);
    return sample(t,source,[round,exit].map((path,i)=>path.with(0,{init:i?right:left,atMs:0})));
  }
  const flag=await probe("requires_review: Bool","!requires_review",{requiresReview:true},{requiresReview:false});
  assert.equal(flag.cycle.condition.key,"start.requires_review");
  assert.equal(flag.cycle.condition.value,true);
  const limit=await probe("quoted: Nat, maximum: Nat","quoted <= maximum",
    {quoted:12,maximum:7},{quoted:6,maximum:10});
  assert.deepEqual(limit.cycle.condition,{a:"start.maximum",b:"start.quoted",op:"<"});
});
