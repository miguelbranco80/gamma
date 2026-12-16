import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { callerClosure,callerExits,callerWaitText } from "../../compiler/bin/model/caller-exits.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-caller-exit-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  return {dir,file};
}
function certificate(root,proof,expected) {
  const file = join(root,proof.file);
  assert.equal(hash(readFileSync(file)),proof.digest);
  assert.deepEqual(proof.expected,expected);
  assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/),expected);
}
const event = (kind,payload,atMs=0) => ({event:{kind,...(payload && {payload})},atMs});
const start = (init={}) => ({atMs:0,init});
async function sample(t,source,paths,tag) {
  const {dir,file} = setup(t,source), p = await program(bin,file);
  const work = liveWork(bin,p);
  assert.equal(work.status,"proved",work.error);
  const waits = callerExits(p,work);
  assert.ok(waits,JSON.stringify(work.gaps));
  for (const path of paths) {
    let frame;
    for (const [i,input] of path.entries()) {
      const step = advance(p,frame,input);
      assert.ok(step.frame);
      waits.observe(frame,step.frame,path.slice(0,i+1));
      frame = step.frame;
    }
  }
  const info = await waits.check(bin,file,dir);
  assert.equal(info.status,"sampled",info.error);
  const row = info.rows.find(x=>x.tag===tag);
  assert.ok(row,JSON.stringify(info));
  return {dir,row,info,p,plan:inductionPlan(bin,file,p.info.digest)};
}

const payout = stripped("04-bench/exp2-payout/intro/review.gamma")
  .replace("event { Recheck }","event { Recheck { cents: Cents } }")
  .replace(/on Recheck => \{([^}]+)\}/,
    "on Recheck(e) => { if e.cents == cents - e.cents { $1 } else { stay NeedsReview } }");

test("one cent and two cents reach the same wait, but only one can ever leave it",t=>{
  const {dir} = setup(t,payout);
  const cli = invoke(dir,bin,["review","main.gamma","--out","inspect"]);
  assert.equal(cli.status,0,cli.stdout);
  const {evidence} = JSON.parse(readFileSync(join(dir,"inspect/report.json")));
  const model = evidence.current.automatic;
  assert.deepEqual(model.callerWaits,["NeedsReview"]);
  assert.equal(model.noStateExit,null);
  assert.equal(model.noTerminalRoute,null);
  const [row] = evidence.currentExecutions.liveWork.callerExits.rows;
  const {sample:stuck,proof} = row.closed;
  const resumed = row.exit;
  assert.deepEqual(row.closed.facts,[{key:"start.cents",equal:true,value:1}]);
  assert.equal(stuck.before.context.cents,1);
  assert.equal(resumed.before.context.cents,2);
  assert.deepEqual(stuck.before.state,resumed.before.state);
  assert.deepEqual(stuck.trace.at(-1).input,resumed.trace.at(-1).input);
  assert.deepEqual(stuck.trace.at(-1).input.event,{kind:"Recheck",payload:{cents:1}});
  for (const x of [stuck,resumed]) {
    assert.deepEqual(x.trace.map(s=>s.event),["init","Bank.pay::TimedOut","Bank.lookup::Missing","Recheck"]);
    assert.deepEqual(x.trace.map(s=>s.atMs),[0,5000,5000,5000]);
    assert.deepEqual(x.calls.map(c=>c.kind),["Bank.pay","Bank.lookup"]);
  }
  assert.deepEqual(stuck.after,{state:{tag:"NeedsReview"},pending:[],timers:[]});
  assert.deepEqual(resumed.after,{state:{tag:"Checking"},pending:["Bank.lookup"],timers:[]});
  certificate(join(dir,"inspect/current"),proof,["sat","unsat"]);
  assert.ok(cli.stdout.includes(callerWaitText(row)));
  const brief = invoke(dir,bin,["review","main.gamma","--brief"]);
  assert.equal(brief.status,0);
  assert.match(brief.stdout,/Idle in NeedsReview with start.cents = 1\. No series of calls can leave this state, queue a request or set a timer\./);
  assert.match(brief.stdout,/In another run with start.cents = 2, Recheck entered Checking/);
  assert.doesNotMatch(brief.stdout,/can need caller input/);
  assert.match(cli.stdout,/In another run with start.cents = 2, Recheck entered Checking/);
});

test("a refused launch and an elapsed timeout changing the saved value cannot supply a stuck checkpoint",async t=>{
  const path = [start({id:"key",cents:1}),
    {atMs:0,event:{kind:"Bank.pay::TimedOut",attemptId:1,claimGen:1}},
    {atMs:0,event:{kind:"Bank.lookup::Missing",attemptId:2,claimGen:1}},
    event("Recheck",{cents:1})];
  const guarded = payout+"\ncontract { enforce amount on Bank.pay(dest,n) => n > 1 }";
  const a = await sample(t,guarded,[path],"NeedsReview");
  assert.equal(a.row.closed,undefined);
  assert.ok(a.info.runs>0 && a.info.skipped.length);
  // Replay has to wait 5s for the first timeout. That changes the
  // value saved on Missing. The sampler also tries a zero-time reply.
  const clock = payout.replace("NeedsReview\n}","NeedsReview(Duration)\n}")
    .replace("machine Payout(id: String, cents: Cents)","machine Payout(id: String, cents: Cents, began: Instant)")
    .replaceAll("enter NeedsReview","enter NeedsReview(now - began)")
    .replace("state NeedsReview {","state NeedsReview(at) {")
    .replace("e.cents == cents - e.cents","at == 5s && e.cents == cents")
    .replace("stay NeedsReview","stay NeedsReview(at)");
  const b = await sample(t,clock,[[start({id:"key",cents:2,began:0}),...path.slice(1)]],"NeedsReview");
  assert.equal(b.row.closed,undefined);
  assert.equal(b.info.runs,1);
  assert.deepEqual(b.info.skipped,[]);
});

const pickup = stripped("compiler/starter/machine/main.gamma").replace("enter Collected(shelf)",
  'if shelf != "" { enter Collected(shelf) } else { stay Ready(shelf) }');

test("a different caller can repair a bad shelf without leaving Ready",async t=>{
  const empty = [start(),event("Arrive",{shelf:""}),event("Collect")];
  const ordinary = [start(),event("Arrive",{shelf:"A"}),event("Collect")];
  const a = await sample(t,pickup,[empty,ordinary],"Ready");
  const closed = a.row.closed;
  assert.deepEqual(closed.facts,[{key:"saved",equal:true,value:""}]);
  assert.deepEqual(a.row.exit.after.state,{tag:"Collected",value:"A"});
  certificate(a.dir,closed.proof,["sat","unsat"]);
  const noCaller = structuredClone(a.plan);
  noCaller.handlers = noCaller.handlers.filter(h=>h.event!=="Collect");
  assert.throws(()=>callerClosure(noCaller,a.p,closed.sample.before),/Missing caller handler/);
  const missing = structuredClone(a.plan);
  delete missing.handlers.find(h=>h.event==="Collect").routes.at(-1).updates.saved;
  assert.equal(callerClosure(missing,a.p,closed.sample.before),undefined);
  const impossible = structuredClone(a.plan);
  impossible.handlers.find(h=>h.event==="Collect").valid="false";
  assert.equal(callerClosure(impossible,a.p,closed.sample.before),undefined);
  const repair = pickup.replace("ignore Arrive","on Arrive(e) => stay Ready(e.shelf)");
  const b = await sample(t,repair,[[...empty,event("Arrive",{shelf:"A"}),event("Collect")]],"Ready");
  assert.equal(b.row.closed,undefined);
  assert.deepEqual(b.row.exit.after.state,{tag:"Collected",value:"A"});
});

const bell = `module Bell
version 1
event { Retry }
states v1 { Waiting terminal Done }
machine Bell {
  init() => enter Waiting
  state Waiting after 2ms => Ring {
    on Ring => stay Waiting
    on Retry => stay Waiting
  }
}`;
test("re-arming a spent timer counts as an exit even with the same saved tag",async t=>{
  const path = [start(),{atMs:2,event:{kind:"Ring",timerId:1,payload:{at:2}}},event("Retry",undefined,2)];
  const a = await sample(t,bell,[path],"Waiting");
  assert.deepEqual(a.row.closed.facts,[]);
  certificate(a.dir,a.row.closed.proof,["sat","unsat"]);
  const b = await sample(t,bell.replace("on Retry => stay","on Retry => enter"),[path],"Waiting");
  assert.equal(b.row.closed,undefined);
  assert.deepEqual(b.row.exit.after.timers,["Ring"]);
});

const lock = `module Stages
version 1
type Count = Int where self >= 0 && self <= 2
event { Step Finish }
states v1 { Waiting(Count) terminal Done }
machine Stages {
  init() => enter Waiting(0)
  state Waiting(n) {
    on Step => {
      if n == 0 { stay Waiting(1) } else { stay Waiting(0) }
    }
    on Finish => {
      if n == 2 { enter Done } else { stay Waiting(n) }
    }
  }
}`;
test("a changing value can stay outside the exit forever, or get there after more than one call",async t=>{
  const path = [start(),event("Step"),event("Step"),event("Finish")];
  const a = await sample(t,lock,[path],"Waiting");
  assert.deepEqual(a.row.closed.facts,[{key:"saved",equal:false,value:2}]);
  certificate(a.dir,a.row.closed.proof,["sat","sat","unsat"]);
  const b = await sample(t,lock.replace("else { stay Waiting(0)","else { stay Waiting(2)"),[path],"Waiting");
  assert.equal(b.row.closed,undefined);
  assert.equal(b.row.exit.after.state.tag,"Done");
});

const retryRead = `module Queue
version 1
type Code = Int where self > 0
event { Retry { code: Code } }
external Probe { send readonly scan(timeout: Duration) -> Answer | TimedOut }
states v1 { Waiting terminal Done }
machine Queue uses Probe {
  init() => enter Waiting
  state Waiting {
    on Retry(e) => {
      if e.code == 0 { send Probe.scan(timeout: 1s) enter Waiting }
      else { stay Waiting }
    }
    on Probe.scan::{Answer | TimedOut} => enter Done
  }
}`;

test("a newly valid value can issue another read without changing tag",async t=>{
  const path = n => [start(),event("Retry",{code:n})];
  const a = await sample(t,retryRead,[path(1)],"Waiting");
  assert.deepEqual(a.row.closed.facts,[]);
  const altered = structuredClone(a.plan);
  altered.handlers.find(h=>h.event==="Retry").valid="true";
  assert.equal(callerClosure(altered,a.p,a.row.closed.sample.before),undefined);
  const b = await sample(t,retryRead.replace("self > 0","self >= 0"),[path(1),path(0)],"Waiting");
  assert.equal(b.row.closed,undefined);
  assert.deepEqual(b.row.exit.after,{state:{tag:"Waiting"},pending:["Probe.scan"],timers:[]});
  const deferred = retryRead.replace("event { Retry","event { Wait Retry")
    .replace("on Retry(e)","defer Wait\n    on Retry(e)");
  const c = await sample(t,deferred,[path(1)],"Waiting");
  assert.equal(c.row.closed,undefined);
  assert.match(c.info.skipped.join(" "),/defer/);
});

test("every caller and payment in a finite domain agrees with the split-payment proof",async t=>{
  const {file} = setup(t,payout.replace("self > 0","self > 0 && self <= 16"));
  const p = await enforcedProgram(bin,file);
  const {machine} = await enforcedProgram(bin,file,p);
  const plan = inductionPlan(bin,file,p.info.digest);
  let now = 0, cases = 0, exits = 0;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"split",nowMs:()=>now});
  t.after(()=>db.close());
  for (let cents=1; cents<=16; cents++) {
    let canRetry = false, proof;
    for (let input=1; input<=16; input++) {
      now = 0;
      const id = "payment-"+(++cases);
      db.createInstance(machine,id,{id,cents});
      for (const [operation,answer] of [["Bank.pay","TimedOut"],["Bank.lookup","Missing"]]) {
        const [cmd] = db.claimPendingOutbox(id,now,machine.protocol.command);
        assert.equal(cmd.kind,operation);
        if (answer==="TimedOut") now += cmd.timeoutMs;
        db.dispatchEvent(machine,id,{kind:operation+"::"+answer,attemptId:cmd.attemptId,claimGen:cmd.claimGen});
      }
      const state = db.getState(id).state;
      assert.deepEqual(state,{tag:"NeedsReview"});
      if (input===1) proof = callerClosure(plan,p,{state,context:db.getContext(id)});
      const next = db.dispatchEvent(machine,id,{kind:"Recheck",payload:{cents:input}});
      const resumed = next.state.tag==="Checking";
      assert.equal(resumed,2*input===cents);
      assert.deepEqual(db.claimPendingOutbox(id,now,machine.protocol.command).map(c=>c.kind),resumed ? ["Bank.lookup"] : []);
      if (resumed) { canRetry = true; exits++; }
    }
    assert.equal(!!proof,!canRetry);
  }
  assert.equal(cases,256);
  assert.equal(exits,8);
});

test("an earlier image flag can decide whether CheckAgain helps after a lost save",async t=>{
  const app = stripped("04-bench/auto-holdout/pocket/pocket-copy.gamma");
  const only = format=>app.replace(/on CheckAgain => \{([^}]+)\}/,
    'on CheckAgain => { if recipe.format == "'+format+'" { $1 } else { stay Waiting(recipe) } }');
  const image = {width:100,height:125,sideways:false,transparent:true};
  const path = [start({photo:"album",request:"job",compact:true}),
    {atMs:0,event:{kind:"Album.inspect::Image",payload:image,attemptId:1,claimGen:1}},
    {atMs:0,event:{kind:"Album.save::TimedOut",attemptId:2,claimGen:1}},
    {atMs:0,event:{kind:"Album.find::Missing",attemptId:3,claimGen:1}},
    event("CheckAgain")];
  for (const format of ["png","jpeg"]) {
    const {row,dir,info} = await sample(t,only(format),[path],"Waiting");
    assert.ok(info.flags>0);
    const failed = format==="png" ? "jpeg" : "png";
    assert.deepEqual(row.closed.facts,[{key:"saved.format",equal:true,value:failed}]);
    certificate(dir,row.closed.proof,["sat","unsat"]);
    const blocked = row.closed.sample;
    assert.equal(blocked.before.state.value.format,failed);
    assert.equal(row.exit.before.state.value.format,format);
    assert.deepEqual(row.exit.after.pending,["Album.find"]);
    assert.deepEqual(blocked.after.pending,[]);
    const replay = s=>s.trace.map(r=>({atMs:r.atMs,...r.input}));
    const before = structuredClone(replay(blocked));
    before[1].event.payload.transparent = !before[1].event.payload.transparent;
    assert.deepEqual(before,replay(row.exit));
    assert.equal(before.at(-1).atMs,30000);
  }
  const rule = '\ncontract { enforce image on Album.save(id,recipe) => recipe.format == "png" }';
  const guarded = await sample(t,only("png")+rule,[path],"Waiting");
  assert.equal(guarded.row.closed,undefined);
  assert.ok(guarded.info.skipped.includes("ContractError"));
  assert.deepEqual(guarded.row.exit.after.pending,["Album.find"]);
});
