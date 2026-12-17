import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { callerExits } from "../../compiler/bin/model/caller-exits.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const app = `module Locker
version 1
event { Unlock }
states v1 { Ready Open Warning terminal Closed }
machine Locker {
  init() => enter Ready
  state Ready { on Unlock => enter Open }
  state Open after 3s => Blink {
    ignore Unlock
    on Blink => enter Warning
  }
  state Warning after 5s => Lock {
    ignore Unlock
    on Lock => enter Closed
  }
}`;

function write(t,src) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-timer-exits-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,src);
  return {dir,file};
}

async function check(file,init={},event={kind:"Unlock"}) {
  const p = await program(bin,file);
  const waits = callerExits(p,liveWork(bin,p));
  let frame;
  const steps = [{atMs:0,init},{atMs:210,event}];
  for (const [i,input] of steps.entries()) {
    const step = advance(p,frame,input);
    waits.observe(frame,step.frame,steps.slice(0,i+1));
    frame = step.frame;
  }
  return waits.check(bin,file);
}

test("only the successful timer path is universal, an exact finish time is a sample",async t=>{
  const {dir,file} = write(t,app);
  const r = invoke(dir,bin,["review",file,"--brief","--out","proof"]);
  assert.equal(r.status,0,r.stderr+r.stdout);
  const {evidence:e} = JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const {exit} = e.currentExecutions.liveWork.callerExits.rows[0];
  assert.deepEqual(exit.trace.map(c=>c.state),["Ready","Open"]);
  assert.deepEqual(exit.after.timers,["Blink"]);
  const c = exit.completion;
  assert.equal(c.all,true);
  assert.deepEqual(c.trace.map(s=>[s.atMs,s.input.event.timerId,s.state]),[[3000,1,"Warning"],[8000,2,"Closed"]]);
  assert.match(r.stdout,/Every committed Unlock in Ready enters Open. If Blink → Lock commit next in order, Gamma reaches Closed/);
  assert.match(r.stdout,/after 8s without another call/);

  // Delay the pump independently. Relative delays use the commit that
  // entered that state, including the late delivery of the first alarm.
  let now = 0;
  const {bindings:{lockerMachine:m}} = await compile(bin,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"example",nowMs:()=>now});
  try {
    const runner = createRunner(m,db,{execEmit(){},execSend(){throw Error("Unexpected request")}});
    runner.create("box",{});
    now = 400;
    runner.dispatch("box",{kind:"Unlock"});
    assert.equal(runner.wake("box").dueAtMs,3400);
    now = 3550;
    await runner.pump("box");
    assert.equal(runner.wake("box").dueAtMs,8550);
    now = 8400;
    assert.equal((await runner.pump("box")).timersFired,0);
    now = 8600;
    await runner.pump("box");
    assert.equal(JSON.parse(db.db.prepare("SELECT state_json FROM envelopes").get().state_json).tag,"Closed");
  } finally { db.close(); }
});

test("the warehouse clock starts only on a count that actually opens matching",async()=>{
  const file = resolve(import.meta.dirname,"../auto-holdout/fresh/warehouse/app.gamma");
  const r = await check(file,{sheet:"A-2",bin:"B-1"},{kind:"Count",payload:{bin:"B-1",badge:"north",units:11}});
  const c = r.rows[0].exit.completion;
  assert.equal(c.all,false);
  assert.equal(c.elapsedMs,300_000);
  assert.equal(c.to,"Review");
});

test("a timer with another destination or a cycle cannot promise completion",async t=>{
  for (const action of ["enter Open","{ if now > 9s { enter Open } else { enter Closed } }"]) {
    const {file} = write(t,app.replace("on Lock => enter Closed","on Lock => "+action));
    const report = await check(file);
    assert.equal(report.status,"sampled");
    assert.equal(report.rows[0].exit.completion,undefined);
  }
});

test("an incorrect next wake is a disagreement even when the stored due time is right",async t=>{
  const {file} = write(t,app), proto = SqliteGammaStore.prototype;
  const derive = proto.deriveWake;
  t.mock.method(proto,"deriveWake",function(...args){
    const w = derive.apply(this,args);
    return w.timerName==="Lock" ? {...w,dueAtMs:w.dueAtMs-1} : w;
  });
  const result = await check(file);
  assert.equal(result.status,"disagreement");
  assert.match(result.disagreement.reason,/alarm or next wake/);
});
