import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { commitCheck,commitFrames,recordFrames } from "../../compiler/bin/core/frames.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { previousProgram } from "../../compiler/bin/core/upgrade.mjs";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

function signal(t,initial,ty="Option<Bool>") {
  const schema = "states v1 { Waiting("+ty+") terminal Done }";
  const text = `module Signal
version 1
event { Close }
${schema}
machine Signal(seed: ${ty}) {
  init() => enter Waiting(${initial})
  state Waiting(s) { on Close => enter Done }
}`;
  function next(value) {
    const migrate = `migrate v1 -> v2 {
  Waiting(v) => Waiting(${value})
  Done => Done
}`;
    return fixture(t,text.replace("version 1","version 2").replace(schema,
      [schema,schema.replace("v1","v2"),migrate].join("\n")));
  }
  return {file:fixture(t,text).file,next};
}

function compare(old,current) {
  const proc = spawnSync(gamma,["refine",old.file,current.file,"--decisions-only","--json"],
    {encoding:"utf8",timeout:15000});
  assert.equal(proc.status,0,proc.stdout+proc.stderr);
  const proof = JSON.parse(proc.stdout);
  const {report} = commitFrames(gamma,old,current,proof);
  return {proof,report};
}

test("all 27 maps of three signals agree on the exact image of the old constructor",async t=>{
  const {file,next} = signal(t,"match seed { Some(b) => Some(false) None => None }");
  const old = await previousProgram(gamma,file);
  const choices = ["None","Some(false)","Some(true)"];
  const values = [{tag:"None"},{tag:"Some",value:false},{tag:"Some",value:true}];
  let complete = 0, reachable = 0;
  for (const x of choices) for (const y of choices) for (const z of choices) {
    const current = next(`match v { None => ${x} Some(b) => if b { ${z} } else { ${y} } }`);
    const {proof,report} = compare(old,current);
    const {bindings:{signalMachine:m}} = await compile(gamma,current.file);
    const unchanged = (state,ctx)=>isDeepStrictEqual(state,m.migrate(1,state,ctx));
    const typed = values.flatMap(value=>values.map(seed=>unchanged({tag:"Waiting",value},{seed}))).every(Boolean);
    const onLaunch = values.map((seed,i)=>{
      const ctx = {seed};
      const state = old.p.machine.init({},()=>assert.fail(),0,ctx).nextState;
      assert.deepEqual(state,{tag:"Waiting",value:values[i ? 1 : 0]});
      return unchanged(state,ctx);
    }).every(Boolean);
    assert.equal(proof.migration.status === "proved",typed);
    assert.equal(commitCheck(report).status === "proved",onLaunch);
    if (typed) complete++;
    if (onLaunch) reachable++;
  }
  assert.deepEqual([complete,reachable],[1,3]);
});

test("connect the actual context and string dictionary, and recheck the archived implication",async t=>{
  const {file,next} = signal(t,'if seed == "green" { "amber" } else { seed }',"String");
  const current = next('if v == "green" { "red" } else { v }');
  const out = join(current.dir,"archive");
  const opts = {upgradeFrom:file,required:["upgrade/commits"]};
  const r = await review(gamma,current.file,{...opts,out});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  assert.equal(r.upgrade.checks.find(c=>c.id === "upgrade/frames").status,"refuted");
  const [arm] = r.upgrade.commits.arms;
  assert.equal(arm.basis,"induction");
  const path = join(out,"upgrade","frames",arm.proof.file);
  assert.equal(hash(readFileSync(path)),arm.proof.digest);
  assert.deepEqual(arm.proof.expected,["sat","unsat"]);
  assert.equal((await recheck(gamma,current.file,{...opts,recheck:out})).status,"met");
  appendFileSync(path,"; changed implication\n");
  const changed = await recheck(gamma,current.file,{...opts,recheck:out});
  assert.match(changed.failures[0].reason,/frames.*obligations/);
  const old = await previousProgram(gamma,file);
  const other = next('if v == "amber" { "red" } else { v }');
  const possible = compare(old,other);
  assert.equal(possible.report.arms[0].symbolic.status,"possible");
  possible.proof.migration.obligations[0].planDigest = "stale";
  assert.throws(()=>commitFrames(gamma,old,other,possible.proof),
    /Mismatched/);
});

test("the old constructor can connect a saved optional field to its immutable input",async t=>{
  for (const initial of ["seed","None"]) {
    const {file,next} = signal(t,initial);
    const old = await previousProgram(gamma,file);
    const {proof,report} = compare(old,next("seed"));
    assert.equal(proof.migration.status,"unverified");
    assert.equal(report.arms[0].symbolic.status,initial === "seed" ? "proved" : "possible");
    assert.deepEqual(report.arms[0].symbolic.unprojected,[]);
  }
});

test("a real private field change can leave every public restart unchanged",async t=>{
  const {file,next} = signal(t,"Some(true)");
  const current = next("None");
  const out = join(current.dir,"archive");
  const r = await review(gamma,current.file,{upgradeFrom:file,out,
    required:["upgrade/commits","upgrade/continuation"]});
  assert.equal(r.completed,true,JSON.stringify(r.failures));
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/commits"]);
  assert.ok(r.upgrade.restarts.samples.every(s=>s.cuts.every(c=>c.status === "matched")));
  const {commits} = r.upgrade;
  const [arm] = commits.arms;
  const {control,candidate,owner,trace,change} = arm.execution;
  const runs = JSON.parse(readFileSync(join(out,"upgrade","restarts.json")));
  const {observations} = runs.find(run=>run.trace === trace);
  assert.deepEqual(change,{path:"value.tag",before:"Some",after:"None"});
  assert.deepEqual(observations[control].image.owners[owner].state.value,{tag:"Some",value:true});
  assert.deepEqual(observations[candidate].image.owners[owner].state.value,{tag:"None"});
  assert.deepEqual(observations[control].view,observations[candidate].view);

  const machine = async f=>(await compile(gamma,f)).bindings.signalMachine;
  const old = {machine:await machine(file)}, newer = {machine:await machine(current.file)};
  const invented = ()=>({arms:[{tag:"Waiting",method:"calculation",status:"proved"}]});
  assert.throws(()=>recordFrames(invented(),old,newer,runs),/contradicted/);
  observations[candidate].image.owners[owner].state.value = {tag:"Some",value:false};
  assert.throws(()=>recordFrames(invented(),old,newer,runs),/differs from generated result/);
});

test("a rejected conversion has a real old input and no invented new database image",async t=>{
  const {file,next} = signal(t,"0","Int");
  const current = next("1 / v");
  const r = await review(gamma,current.file,{upgradeFrom:file,
    required:["upgrade/commits","upgrade/continuation"]});
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/commits","upgrade/continuation"]);
  const [arm] = r.upgrade.commits.arms;
  assert.equal(arm.status,"refuted");
  assert.equal(arm.execution.phase,"migrate");
  assert.equal(arm.execution.error.name,"ArithmeticError");
  assert.ok(arm.execution.control);
  assert.equal(arm.execution.candidate,undefined);
  assert.match(r.failures[1].reason,/division by zero/);
});

test("a targeted launch is additive and binds the saved value to its real source",async t=>{
  const {file,next} = signal(t,"if seed < 1000000 { seed + 27 } else { 0 }","Int");
  const current = next("if v == 73125 { 0 } else { v }");
  const out = join(current.dir,"archive");
  const opts = {upgradeFrom:file,required:["upgrade/commits","upgrade/continuation"]};
  const baseline = await review(gamma,next("v").file,opts);
  assert.equal(baseline.status,"met",JSON.stringify(baseline.failures));
  const r = await review(gamma,current.file,{...opts,out});
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/commits"]);
  const {previous,comparison,commits} = r.upgrade;
  const [arm] = commits.arms;
  assert.equal(arm.status,"refuted");
  assert.deepEqual(arm.execution.change,{path:"value",before:73125,after:0});
  const fixed = baseline.upgrade.previous.traces.map(t=>t.digest);
  assert.deepEqual(previous.traces.filter(t=>!t.migration).map(t=>t.digest),fixed);
  const trace = previous.traces.find(t=>t.index === arm.search.trace);
  assert.equal(trace.index,arm.execution.trace);
  assert.equal(trace.migration,comparison.migration.obligations[0].digest);
  const path = join(out,"upgrade","previous",trace.file);
  const log = JSON.parse(readFileSync(path));
  assert.equal(log.observed.history[0].input.init.seed,73098);
  assert.equal(log.observed.checkpoints[0].current.state.value,73125);
  assert.equal(log.query,arm.search.query);
  assert.equal((await recheck(gamma,current.file,{...opts,recheck:out})).recheck.status,"reproduced");
  appendFileSync(path," ");
  const changed = await recheck(gamma,current.file,{...opts,recheck:out});
  assert.match(changed.failures[0].reason,/previous.*run-/);
});

const relay = `module Relay
version 1
event { Open(Int) Pick(Int) }
states v1 { Held(String) Forwarded(String) terminal Finished(String) }
machine Relay(id:String) {
  init() => enter Held(if id == "first" { "second" } else { id })
  state Held(code) {
    ignore Pick
    on Open(n) => if n == 4319 { enter Forwarded(code) } else { stay Held(code) }
  }
  state Forwarded(code) {
    ignore Open
    on Pick(n) => if n == 7011 { enter Finished(code) } else { stay Forwarded(code) }
  }
}`;

function relayPair(t,source,change) {
  const schema = source.match(/^states v1 .+$/m)[0];
  const migrate = `migrate v1 -> v2 {
    Held(code) => Held(${change})
    Forwarded(code) => Forwarded(code)
    Finished(code) => Finished(code)
  }`;
  const release = source.replace("version 1","version 2").replace(schema,
    [schema,schema.replace("v1","v2"),migrate].join("\n"));
  const {file,dir} = fixture(t,release);
  return {file,dir,upgradeFrom:fixture(t,source).file};
}

test("the two releases carry different private strings through the same rare inputs",async t=>{
  const {file,dir,upgradeFrom} = relayPair(t,relay,'if code == "north" { "second" } else { code }');
  const out = join(dir,"archive");
  const opts = {upgradeFrom,required:["upgrade/decisions","upgrade/commits","upgrade/continuation"]};
  const r = await review(gamma,file,{...opts,out});
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/commits","upgrade/continuation"]);
  const {previous,commits} = r.upgrade;
  const [arm] = commits.arms;
  assert.ok(arm.search.continuation.stats.replays);
  const trace = previous.traces[arm.search.trace];
  const script = JSON.parse(readFileSync(join(out,"upgrade","previous",trace.file)));
  assert.deepEqual(script.observed.history.map(h=>h.input.init ?? h.input.event),[
    {id:"north"},{kind:"Open",payload:4319},{kind:"Pick",payload:7011}
  ]);
  const runs = JSON.parse(readFileSync(join(out,"upgrade","restarts.json")));
  const run = runs.find(run=>run.trace === arm.search.trace);
  const start = run.rows.find(row=>row.after === 1);
  assert.equal(start.status,"changed");
  assert.equal(start.error.at,3);
  const values = sequence=>sequence.map(key=>run.observations[key].view.owners[0].result?.value);
  assert.deepEqual(values(start.control),[undefined,undefined,"north"]);
  assert.deepEqual(values(start.candidate),[undefined,undefined,"second"]);
  assert.equal((await recheck(gamma,file,{...opts,recheck:out})).recheck.status,"reproduced");
});
