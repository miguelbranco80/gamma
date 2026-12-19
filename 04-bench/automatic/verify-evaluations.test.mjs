// Exercise the installed verifier, independent replays and the CI exit.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {delimiter,join} from "node:path";
import test from "node:test";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const bare=`module Divide
version 1
event { Calculate }
states v1 { Waiting terminal Done(Int) }
machine Divide(n: Int) {
  init() => enter Waiting
  state Waiting { on Calculate => enter Done(n / 2) }
}`;

const late=`module Inventory
version 1
states v1 { Taking(Int) terminal Closed(Int) }
machine Inventory {
  init() => enter Taking(0)
  state Taking(n) after 31d => Seal {
    on Seal => enter Closed(2400 / n)
  }
}`;
const claim="contract { liveness finishes: always (in Taking ~> in Closed) }";
const strict=["--require","Evaluations"];

function verify(t,source) {
  const {dir,file}=fixture(t,source);
  const save=(name,s)=>writeFileSync(join(dir,name),s,{mode:0o755});
  const run=(exit,args,env=process.env)=>{
    const r=spawnSync(gamma,["verify",file,"--json",...args],{cwd:dir,encoding:"utf8",env,timeout:90000});
    assert.ifError(r.error);
    assert.equal(r.status,exit,r.stderr+r.stdout);
    const report=JSON.parse(r.stdout);
    if (!exit) assert.equal(report.status,"bounded");
    return report;
  };
  return {dir,run,save};
}

test("an unannotated machine can require a nonempty proof and keep the solver input",t=>{
  const {dir,run}=verify(t,bare);
  const r=run(0,[...strict,"--out","saved"]);
  assert.deepEqual(r.claims,[]);
  assert.equal(r.evaluations.status,"proved");
  assert.equal(r.evaluations.counts.proved,1);
  assert.match(r.replay,/--require 'Evaluations'/);
  const archive=join(dir,"saved","evaluations");
  const {summary,facts}=JSON.parse(readFileSync(join(archive,"checks.json")));
  assert.deepEqual(summary,r.evaluations);
  assert.equal(facts.digest,r.evaluations.digest);
  assert.equal(facts.proof.digest,facts.evaluation.proof.requires);
  for (const x of [facts.assignments,facts,facts.evaluation]) rerunProof(x,archive,x.proof.expected);
  assert.ok(run(1,[...strict,"--require","Inv_absent"]).diagnostics.some(d=>d.code==="E0806"));
  assert.ok(run(1,[]).diagnostics.some(d=>d.code==="E0805"));
});

test("a real bad calculation stops CI even without a user claim",t=>{
  const {run}=verify(t,bare.replace("n / 2","2 / n"));
  const r=run(1,strict);
  assert.equal(r.status,"unverified");
  assert.equal(r.controlStatus,"bounded");
  assert.deepEqual(r.diagnostics.map(d=>d.code),["E0830"]);
  assert.equal(r.evaluations.failure.trace[0].init.n,0);
  assert.equal(r.evaluations.failure.event,"Calculate");
  assert.match(r.evaluations.failure.message,/division by zero/);
});

test("either location for liveness preserves TLC and reports the separate execution failure",t=>{
  for (const policy of [false,true]) {
    const {run,save}=verify(t,policy?late:late+"\n"+claim);
    if (policy) save("owner.policy",claim.replace("in Taking ~> in Closed","!is_terminal ~> is_terminal"));
    const r=run(1,policy?["--policy","owner.policy","--require","Live_finishes"]:[]);
    assert.equal(r.status,"unverified");
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.claims[0].status,"bounded");
    assert.equal(r.evaluations.status,"failed",r.evaluations.summary);
    assert.equal(r.evaluations.failure.atMs,31*86400000);
    assert.equal(r.evaluations.failure.replayed,true);
    assert.deepEqual(r.diagnostics.map(d=>d.code),["E0830"]);
    assert.deepEqual(r.trace,[]);
  }
});

test("a conditional clock bound remains visible and fails a strict job",t=>{
  const {run}=verify(t,late.replace("Taking(0)","Taking(1)")+"\n"+claim);
  const normal=run(0,["--require","Live_finishes"]);
  assert.equal(normal.evaluations.counts.conditional,1);
  const strictRun=run(1,strict);
  assert.equal(strictRun.evaluations.status,"incomplete");
  assert.equal(strictRun.evaluations.first.marginMs,31*86400000);
  assert.deepEqual(strictRun.diagnostics.map(d=>d.code),["E0831"]);
  assert.equal(strictRun.controlStatus,"bounded");
  assert.equal(strictRun.claims[0].status,"bounded");
});

test("an empty list and a missing solver cannot certify calculations",t=>{
  const empty=verify(t,bare.replace("n / 2","n")).run(1,strict);
  assert.equal(empty.evaluations.status,"empty");
  assert.deepEqual(empty.diagnostics.map(d=>d.code),["E0831"]);
  for (const source of [bare,late+"\n"+claim]) {
    const {dir,run,save}=verify(t,source);
    save("z3","#!/bin/sh\nexit 127\n");
    const r=run(1,source===bare?strict:[],{...process.env,PATH:dir+delimiter+process.env.PATH});
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.evaluations.status,"unavailable");
    assert.deepEqual(r.diagnostics.map(d=>d.code),["E0831"]);
  }
});

test("an optional caller can stay silent while a later timer throws",t=>{
  const program=handler=>late.replace("states v1","event { Ping }\nstates v1")
    .replace("on Seal =>",handler+"\n    on Seal =>")+"\n"+claim;
  for (const handler of ["ignore Ping","on Ping => stay Taking(n)","on Ping => enter Closed(3)"]) {
    const {run}=verify(t,program(handler));
    const r=run(1,["--require","Live_finishes"]);
    assert.deepEqual(r.diagnostics.map(d=>d.code),["E0830"]);
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.evaluations.failure.search,"deadlines");
    const [start,end]=r.evaluations.failure.trace;
    assert.deepEqual(start.init,{});
    assert.equal(end.event.kind,"Seal");
    assert.equal(end.atMs-start.atMs,31*86400000);
  }
  const repair=verify(t,program("ignore Ping").replace("enter Taking(0)","enter Taking(10)"));
  assert.equal(repair.run(0,["--require","Live_finishes"]).evaluations.failure,undefined);
});

const commonMarket=`module Market
version 1
external Stock { send readonly quote(timeout: Duration) -> Read | TimedOut }
states v1 { Holding(Int) terminal Closed(Int) }
machine Market uses Stock {
  init() => {
    send Stock.quote(timeout: 3s)
    enter Holding(0)
  }
  state Holding(n) after 31d => Close {
    on Stock.quote::{Read | TimedOut} => stay Holding(n)
    on Close => enter Closed(420 / n)
  }
}`;
// Retain a proof-only case. The ordinary value sampler cannot construct
// this launch, but the independent proof can find and commit it.
const market=commonMarket.replace("external Stock","type Batch = Int where self == 211 * 19\nexternal Stock")
  .replace("machine Market uses","machine Market(units: Batch) uses");
const mustLeave="contract { liveness finishes: always (in Holding ~> in Closed) }";

test("a required exit has no successful decision even when sampling misses the launch",t=>{
  for (const policy of [false,true]) {
    const {run,dir,save}=verify(t,policy?market:market+"\n"+mustLeave);
    if (policy) save("owner.policy",mustLeave.replace("in Holding ~> in Closed","!is_terminal ~> is_terminal"));
    const r=run(1,[...policy?["--policy","owner.policy"]:[],"--require","Live_finishes","--out","proof"]);
    assert.deepEqual(r.diagnostics.map(x=>x.code),["E0832"],JSON.stringify(r.diagnostics));
    assert.match(r.diagnostics[0].message,/Live_finishes requires leaving Holding/);
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.claims[0].status,"bounded");
    assert.equal(r.evaluations.status,"incomplete");
    assert.equal(r.evaluations.failure,undefined);
    assert.equal(r.evaluations.blockedExit.state,"Holding");
    const path=join(dir,"proof","evaluations");
    const {opening,run:search}=JSON.parse(readFileSync(join(path,"checks.json"),"utf8"));
    assert.equal(search.firstFailure,undefined);
    assert.equal(opening.digest,r.evaluations.digest);
    assert.equal(opening.proof.digest,r.evaluations.blockedExit.proof);
    assert.equal(opening.observations[0].launch.state.tag,"Holding");
    assert.equal(opening.observations[0].synthetic.name,"ArithmeticError");
    rerunProof(opening,path,["sat","unsat","sat","unsat","sat"]);
  }
});

test("a proof about one tag cannot defeat an unrelated promise or survive an actual escape",t=>{
  const check=(program,formula)=>verify(t,program+"\n"+formula).run(0,["--require","Live_finishes"]);
  const allowed=check(market,mustLeave.replace("in Holding ~> in Closed","in Holding ~> in Holding"));
  assert.equal(allowed.evaluations.blockedExit.state,"Holding");
  const repair=check(market.replace("Holding(0)","Holding(10)"),mustLeave);
  assert.equal(repair.evaluations.blockedExit,undefined);
  const shortcut=check(market.replace("stay Holding(n)","enter Closed(1)"),mustLeave);
  assert.equal(shortcut.evaluations.blockedExit,undefined);
  const strictOnly=verify(t,market).run(1,strict);
  assert.deepEqual(strictOnly.diagnostics.map(d=>d.code),["E0831"]);
  assert.equal(strictOnly.evaluations.blockedExit.state,"Holding");
});

test("a real late pump can preempt the quick escape and stop a liveness check",t=>{
  for (const sample of [commonMarket,commonMarket.replace("stay Holding(n)","enter Closed(1)")]) {
    const {run}=verify(t,sample+"\n"+mustLeave);
    const r=run(1,["--require","Live_finishes"]);
    assert.deepEqual(r.diagnostics.map(x=>x.code),["E0830"]);
    assert.equal(r.controlStatus,"bounded");
    assert.equal(r.evaluations.blockedExit,undefined);
    const f=r.evaluations.failure;
    assert.equal(f.replayed,true);
    assert.deepEqual([f.search,f.schedule,f.calls],["competing","late",undefined]);
    assert.deepEqual(f.trace.map(i=>[i.atMs,i.event?.kind]),[[0,undefined],[31*86400000,"Close"]]);
  }
});
