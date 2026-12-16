// Keep TLC, the path checker and the independent public runner separate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "@gamma/runtime";
import { deadlockReplay } from "../../compiler/bin/model/deadlock-replay.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-stop-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  const report = JSON.parse(invoke(dir,gamma,["verify",file,"--automatic","--json"]).stdout);
  assert.ok(report.diagnostics.some(d=>d.code==="E0807" && /Deadlock/.test(d.message)));
  return {dir,file,report,replay:()=>deadlockReplay(gamma,file,report)};
}

function live(machine,start=0) {
  let now = start;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>now});
  const runner = createRunner(machine,db,{});
  runner.create("x",{});
  return {db,runner,advance:at=>{ now=at; }};
}

const cross = `module Connect
version 1
event { First { a: Int } Finish { b: Int } }
states v1 { Starting Waiting { x: Int } Stalled terminal Done }
machine Connect() {
  init() => enter Starting
  state Starting {
    ignore Finish
    on First(e) => enter Waiting { x: e.a }
  }
  state Waiting(s) {
    ignore First
    on Finish(e) => if s.x*2 + e.b*3 == 95058 && s.x*5 + e.b*7 == 225917 { enter Stalled } else { enter Done }
  }
  state Stalled { ignore First ignore Finish }
}`;

test("solve two caller inputs together and reject a changed amount or a runnable store",async t=>{
  const {file,replay} = fixture(t,cross);
  const r = await replay();
  assert.equal(r.status,"replayed",r.reason);
  assert.equal(r.pathCheck.status,"matched");
  const [,first,last] = r.trace;
  assert.equal(first.input.event.payload.a,12345);
  assert.equal(last.input.event.payload.b,23456);
  const {machine} = await program(gamma,file);
  for (const b of [23455,23456,23457]) {
    const {db,runner} = live(machine);
    try {
      runner.dispatch("x",{kind:"First",payload:{a:12345}});
      runner.dispatch("x",{kind:"Finish",payload:{b}});
      assert.equal(runner.getState("x").state.tag,b===23456 ? "Stalled" : "Done");
      // "Blocked" alone includes successful terminal states.
      assert.equal(runner.wake("x").kind,"Blocked");
      assert.equal(machine.terminalTags.has(runner.getState("x").state.tag),b!==23456);
    } finally { db.close(); }
  }
  t.mock.method(SqliteGammaStore.prototype,"deriveWake",()=>({kind:"RunnableNow"}));
  const mismatch = await replay();
  assert.equal(mismatch.status,"unreplayed");
  assert.equal(mismatch.pathCheck.status,"open");
  assert.match(mismatch.reason,/SQLite can still run/);
});

const alarm = `module Timer
version 1
states v1 { Waiting { deadline: Instant } terminal Done }
machine Timer() {
  init() => enter Waiting { deadline: now + 3ms }
  state Waiting(s) after 2ms => Alarm {
    on Alarm => if now == s.deadline + 17ms { stay Waiting(s) } else { enter Done }
  }
}`;

test("the alarm is due at 2 ms but only delivery at 20 ms gets stuck",async t=>{
  const {file,replay} = fixture(t,alarm);
  const run = await replay();
  assert.equal(run.status,"replayed",run.reason);
  assert.equal(run.pathCheck.status,"matched");
  assert.equal(run.trace[1].atMs,20);
  assert.equal(run.trace[1].input.event.payload.at,2);
  const {machine} = await program(gamma,file);
  for (const time of [1,2,19,20,21]) {
    const {db,runner,advance} = live(machine);
    try {
      advance(time);
      const result = await runner.pump("x");
      assert.equal(result.timersFired,Number(time>=2));
      assert.equal(runner.wake("x").kind,time<2 ? "DueAt" : "Blocked");
      assert.equal(runner.getState("x").state.tag,time<2 || time===20 ? "Waiting" : "Done");
    } finally { db.close(); }
  }
  // Same state name, different timer generation. There is now fresh work.
  writeFileSync(file,alarm.replace("stay Waiting(s)","enter Waiting(s)"));
  const rearm = await replay();
  assert.equal(rearm.status,"unreplayed");
  assert.equal(rearm.pathCheck.basis,"work");
  const rearmed = live((await program(gamma,file)).machine);
  try {
    rearmed.advance(20);
    assert.equal((await rearmed.runner.pump("x")).timersFired,1);
    assert.equal(rearmed.runner.wake("x").dueAtMs,22);
  } finally { rearmed.db.close(); }
});

test("an impossible timer path keeps review blocked and produces a rerunnable source check",t=>{
  const source = alarm.replace("after 2ms","after 3ms").replace("now == s.deadline + 17ms","now < s.deadline");
  const {dir,file} = fixture(t,source);
  const out = join(dir,"evidence");
  const result = spawnSync(gamma,["review",file,"--json","--out",out],{cwd:dir,encoding:"utf8",timeout:90000});
  assert.equal(result.status,2,result.stderr);
  const r = JSON.parse(result.stdout);
  const {pathCheck:check,status} = r.evidence.deadlock;
  assert.equal(r.status,"unverified");
  assert.equal(status,"unreplayed");
  assert.equal(check.status,"excluded");
  assert.equal(check.basis,"path");
  assert.ok(!r.evidence.currentInduction.states.find(s=>s.tag==="Waiting").excluded);
  const script = readFileSync(join(out,"current",check.proof.file));
  assert.equal(createHash("sha256").update(script).digest("hex"),check.proof.digest);
  const z = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(z.status,0,z.stderr);
  assert.deepEqual(z.stdout.trim().split(/\r?\n/),["sat","unsat","unsat"]);
  assert.deepEqual(check.proof.expected,["sat","unsat","unsat"]);
});

test("a real stall can require a nonzero start and a particular reply payload",async t=>{
  const {file,replay} = fixture(t,`module Read
version 1
external Desk { send readonly fetch(timeout: Duration) -> Ready(Int) | TimedOut }
states v1 { Reading terminal Done }
machine Read() uses Desk {
  init() => if now == 1700000000017 { send Desk.fetch(timeout: 3s) enter Reading } else { enter Done }
  state Reading {
    on Desk.fetch::Ready(x) => if x*x + 7 == 152399032 { stay Reading } else { enter Done }
    on Desk.fetch::TimedOut => enter Done
  }
}`);
  const r = await replay();
  assert.equal(r.status,"replayed",r.reason);
  assert.equal(r.pathCheck.status,"matched");
  assert.deepEqual(r.trace.map(s=>s.atMs),[1700000000017,1700000000017]);
  assert.equal(Math.abs(r.trace[1].input.event.payload),12345);
  assert.equal(r.calls.length,1);
  assert.equal(r.calls[0].attemptId,r.trace[1].input.event.attemptId);
  const {machine} = await program(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"public",nowMs:()=>1700000000017});
  try {
    const runner = createRunner(machine,db,{execSend:async()=>({tag:"Ready",value:12345})});
    runner.create("x",{});
    await runner.pump("x");
    assert.equal(runner.wake("x").kind,"Blocked");
    assert.equal(db.db.prepare("SELECT status FROM outbox").get().status,"Settled");
  } finally { db.close(); }
});

test("one impossible branch cannot exclude a different branch reaching the same state",async t=>{
  const source = alarm.replace("after 2ms","after 3ms")
    .replace("if now == s.deadline","if now < s.deadline { stay Waiting(s) } else if now == s.deadline");
  const {file,report,replay} = fixture(t,source);
  const r = await replay();
  assert.equal(r.status,"replayed",r.reason);
  assert.equal(r.trace.at(-1).atMs,20);
  assert.equal(r.trace.at(-1).input.event.payload.at,3);
  // An unrelated induction result must never dismiss this model trace.
  const stale = await deadlockReplay(gamma,file,report,{facts:{
    digest:"other-build",status:"proved",states:[{tag:"Waiting",excluded:true}],
  }});
  assert.equal(stale.status,"unreplayed");
  assert.equal(stale.pathCheck.status,"unverified");
  assert.match(stale.reason,/matching source certificate/);
});
