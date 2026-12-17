// Compare the solver to commits from ordinary generated code. Calculate
// each expected admission and answer independently of Gamma's formulas.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, ContractError, RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { initialGuards } from "../../compiler/bin/model/initial-guards.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { viewReplay } from "../../compiler/bin/model/view-replay.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = `module Counter
version 1
type Count = Int where self >= 0 && self <= 4
external Meter {
  send readonly record(scale_at: Count, timeout: Duration) -> Known | TimedOut
}
states v1 { Waiting terminal Done(Count) }
machine Counter(amount_due: Count, spare: Count, use_meter: Bool) uses Meter {
  init() => {
    send Meter.record(amount_due, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Meter.record::Known => enter Done(amount_due)
    on Meter.record::TimedOut => enter Done(0)
  }
}
view v1 -> Int {
  Waiting => 0
  Done(n) => 10 / (n - 3)
}
contract { enforce limit on Meter.record(v) => v != 3 }`;
const send = "send Meter.record(amount_due, timeout: 1s)";
const call = value => source.replace("record(amount_due,", "record("+value+",");
const otherwise = predicate => source.replace(send+"\n    enter Waiting",
  "if "+predicate+" { "+send+" enter Waiting } else { enter Done(amount_due) }");
const update = source.replace("states v1","event { Update(Count) }\nstates v1")
  .replace("state Waiting {","state Waiting { on Update(q) => enter Done(q)");

async function prepare(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-start-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,text);
  const facts = sourceFacts(bin,file);
  assert.equal(facts.status,"proved",facts.error);
  const program = await enforcedProgram(bin,file);
  const view = await viewReplay(bin,file,facts,dir);
  assert.ok(!view.error,view.error);
  assert.equal(view.open,1);
  const check = view.safety.checks[0];
  return {dir,file,view,check,...program};
}

function certified({dir,check,view}) {
  assert.equal(check.status,"proved",check.reason);
  const {proof} = check;
  assert.equal(proof.requiresStartGuards,true);
  assert.ok(view.safety.startGuards.sample.state);
  const f = join(dir,proof.file);
  assert.equal(hash(readFileSync(f,"utf8")),proof.digest);
  const replay = invoke(dir,"z3",[f]);
  assert.equal(replay.status,0,replay.stderr);
  assert.deepEqual(replay.stdout.trim().split(/\r?\n/),["sat","unsat"]);
}

test("a guard on a launch protects only the request actually sent", async t=>{
  const trials = [
    [source, a=>a!==3],
    [call("spare"), (_,b)=>b!==3],
    [call("if use_meter { amount_due } else { spare }"), (a,b,use)=>(use?a:b)!==3],
    [call("if amount_due == 3 { 3 } else { spare }"), (a,b)=>a!==3 && b!==3],
    [source.replace("v != 3","v < 0"), ()=>false],
    [otherwise("use_meter"), (a,b,use)=>!use || a!==3],
    [otherwise("amount_due == 3"), a=>a!==3],
    [update, a=>a!==3],
    [source.replace(send,send+" send Meter.record(spare, timeout: 2s)"), (a,b)=>a!==3 && b!==3],
  ];
  const counts = {tried:0,admitted:0,failed:0,safe:0,blocked:0,broken:0};
  for (const [text,allows] of trials) {
    const app = await prepare(t,text);
    const {machine,view,views,check} = app;
    const store = new SqliteGammaStore({dbPath:":memory:",bootId:"counter",nowMs:()=>0});
    const cases = [0,1,2,3,4];
    let saved = 0, failed = 0;
    try {
      for (const amountDue of cases) for (const spare of cases) for (const useMeter of [false,true]) {
        const id = "run-"+(++counts.tried);
        const start = () => store.createInstance(machine,id,{amountDue,spare,useMeter}).state;
        if (!allows(amountDue,spare,useMeter)) {
          assert.throws(start,ContractError);
          continue;
        }
        let state = start();
        if (text===update) {
          state = store.dispatchEvent(machine,id,{kind:"Update",payload:3}).state;
        } else if (state.tag==="Waiting") {
          const c = store.claimPendingOutbox(id,0)[0];
          state = store.dispatchEvent(machine,id,{kind:"Meter.record::Known",
            attemptId:c.attemptId,claimGen:c.claimGen}).state;
        }
        saved++;
        const expected = text===update ? 3 : amountDue;
        assert.deepEqual(state,{tag:"Done",value:expected});
        if (expected===3) {
          failed++;
          assert.throws(()=>views.v1(state),ArithmeticError);
        } else assert.equal(views.v1(state),Math.trunc(10/(expected-3)));
      }
    } finally { store.close(); }
    counts.admitted+=saved;
    counts.failed+=failed;
    if (!saved) {
      counts.blocked++;
      assert.equal(check.status,"open");
      assert.equal(view.firstFailure,undefined);
      assert.ok(view.gaps.includes("No confirmed launch with guards enabled"));
    } else if (failed) {
      counts.broken++;
      assert.equal(check.status,"open");
      assert.equal(view.status,"failed",JSON.stringify(view.gaps));
      assert.equal(view.firstFailure.state.value,3);
      assert.ok(view.firstFailure.replayed);
      if (text===update) assert.equal(view.firstFailure.trace.at(-1).event.kind,"Update");
    } else {
      counts.safe++;
      certified(app);
      if (text.includes("2s)")) assert.equal(view.safety.startGuards.sites.length,2);
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts,{tried:450,admitted:309,failed:57,safe:4,blocked:1,broken:4});
});

const limited=call("spare")
  .replace("external Meter","type One = Int where self == 1\nfn allowed(q: One) -> Bool { true }\nexternal Meter")
  .replace("v != 3","allowed(v)");

test("a guard that throws can direct a retry but cannot supply a failed read",async t=>{
  for (const [code,error] of [
    [limited,RefinementError],
    [limited.replace("allowed(v)","1 / (if v == 1 { 1 } else { 0 }) > 0"),ArithmeticError],
  ]) {
    const {dir,file,machine:m,views,view,check}=await prepare(t,code);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
    t.after(()=>db.close());
    const start=spare=>db.createInstance(m,"id",{amountDue:3,spare,useMeter:false});
    assert.throws(()=>start(0),error);
    assert.equal(db.getState("id"),null);
    start(1);
    const [{attemptId,claimGen}]=db.claimPendingOutbox("id",0,m.protocol.command);
    db.dispatchEvent(m,"id",{kind:"Meter.record::Known",attemptId,claimGen});
    const {state}=db.getState("id");
    assert.throws(()=>views.v1(state),ArithmeticError);
    assert.equal(check.status,"open");
    assert.equal(view.status,"failed");
    assert.equal(view.firstFailure.name,"ArithmeticError");
    assert.deepEqual(view.firstFailure.state,state);
    assert.equal(view.firstFailure.trace[0].init.spare,1);
    if (!view.explored.replays) assert.equal(view.withStartGuards?.replays,1);
    if (code===limited) {
      const cli=invoke(dir,bin,["review",file,"--brief"]);
      assert.equal(cli.status,1,cli.stdout);
      assert.match(cli.stdout,/^FAILED.*\n.*SQLite committed Done.*view v1.*division by zero/);
    }
  }
  const safe=await prepare(t,limited.replace("record(spare,","record(amount_due,"));
  certified(safe);
  assert.ok(safe.view.explored.guarded>0);
  assert.equal(safe.view.withStartGuards,undefined);
  const denied=await prepare(t,limited.replace("record(spare,","record(0,"));
  assert.equal(denied.check.status,"open");
  assert.equal(denied.view.firstFailure,undefined);
});

test("the same helper failing before the guard is a machine failure",async t=>{
  const {file,view}=await prepare(t,limited.replace("send Meter.record(spare,",
    "let checked = allowed(amount_due) send Meter.record(spare,"));
  assert.equal(view.explored.guarded,0);
  assert.equal(view.withStartGuards,undefined);
  assert.ok(view.gaps.includes("decision failed"));
  assert.equal(view.firstFailure,undefined);
  const decision=await expressionReplay(bin,file,sourceFacts(bin,file));
  assert.equal(decision.status,"failed");
  assert.equal(decision.firstFailure.target.label,"let checked");
  assert.equal(decision.firstFailure.name,"RefinementError");
});

const names = `module Audit
version 1
external Meter {
  send readonly record(name: String, timeout: Duration) -> Known | TimedOut
  send readonly audit(name: String, timeout: Duration) -> Logged | TimedOut
}
type Count = Int where self >= 0 && self <= 4
states v1 { Waiting terminal Done(Count) }
machine Audit(amount_due: Count, label: String) uses Meter {
  init() => {
    send Meter.record(label, timeout: 1s)
    send Meter.audit(label, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Meter.record::Known => if label == "spare" { enter Done(1) } else { enter Done(amount_due) }
    on Meter.record::TimedOut => enter Done(0)
    on Meter.audit::Logged => stay Waiting
    on Meter.audit::TimedOut => stay Waiting
  }
}
view v1 -> Int {
  Waiting => 0
  Done(n) => 10 / (n - 3)
}
contract {
  enforce keep on Meter.record(v) => amount_due != 3 || v == "cold"
  enforce other on Meter.audit(v) => v != "hot"
}`;

test("distinct guard literals use one numbering even when absent from the application",async t=>{
  const {view,check} = await prepare(t,names);
  assert.equal(check.status,"open");
  assert.equal(view.status,"failed",JSON.stringify(view.gaps));
  assert.deepEqual(view.firstFailure.trace[0].init,{amountDue:3,label:"cold"});
  assert.ok(view.withStartGuards.replays);
  for (const safe of [names.replace('!= "hot"','!= "cold"'),names.replace('== "cold"','== "spare"')])
    certified(await prepare(t,safe));
});

test("the human report names the extra assumption and a different build cannot supply it",async t=>{
  const {dir,file} = await prepare(t,source);
  const old = await enforcedProgram(bin,file);
  const r = invoke(dir,bin,["review",file]);
  assert.equal(r.status,0,r.stdout);
  assert.match(r.stdout,/fresh start with startup guards enabled/);
  assert.match(r.stdout,/launch rules for Meter.record/);
  writeFileSync(file,call("spare"));
  await assert.rejects(initialGuards(bin,file,inductionPlan(bin,file),old),/Different launch/);
});
