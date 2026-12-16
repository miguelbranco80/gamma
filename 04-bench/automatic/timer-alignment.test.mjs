// Verify both sides independently. Re-run the emitted obligations with
// Z3 and replay reported inputs directly through an ordinary generated
// machine and SQLite, without the path generator or the replay harness.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { timerAlignment } from "../../compiler/bin/model/timer-alignment.mjs";
import { alignmentChanges } from "../../compiler/bin/model/timer-text.mjs";
import { corpus, stripped, invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const appointment = stripped("04-bench/exp6-first-use/appointments/main.gamma");
const fields = result => result.timers.flatMap(t => t.fields);

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-timers-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return dir;
}

async function check(t,code) {
  const dir = temp(t), file = join(dir,"main.gamma");
  writeFileSync(file,code);
  const { bindings,digest } = await compile(gamma,file);
  const result = await timerAlignment(gamma,file,digest,dir);
  assert.ok(["analyzed","no-replay"].includes(result.status),result.error ?? result.status);
  const proof = join(dir,result.proof.file);
  assert.equal(hash(readFileSync(proof)),result.proof.digest);
  const z3 = spawnSync("z3",[proof],{ encoding:"utf8",timeout:5000 });
  assert.equal(z3.status,0,z3.stderr);
  assert.deepEqual(z3.stdout.trim().split(/\r?\n/),result.proof.expected);
  const machine = Object.values(bindings).find(v => v?.step && v?.protocol);
  return { dir,file,machine,result,f:fields(result)[0] };
}

function store(clock,dbPath = ":memory:") {
  return new SqliteGammaStore({ dbPath,bootId:"independent",nowMs:() => clock.ms });
}

function verify(machine,result,evidence,getInstant) {
  const clock = {}, db = store(clock);
  try {
    for (const { atMs,init,event } of result.traces[evidence.trace]) {
      clock.ms = atMs;
      if (init) db.createInstance(machine,"t",init);
      else assert.equal(db.dispatchEvent(machine,"t",event).accepted,true);
      db.claimPendingOutbox("t",clock.ms,machine.protocol.command);
    }
    const [active] = db.findDueTimers("t",Number.MAX_SAFE_INTEGER);
    assert.equal(clock.ms,evidence.atMs);
    assert.equal(active.timerId,evidence.timerId);
    assert.equal(active.dueAtMs,evidence.dueAtMs);
    assert.equal(getInstant(db.getState("t").state.value),evidence.instantMs);
  } finally { db.close(); }
}

test("all stripped executables, including legitimate independent dates in scheduler and payout", async t => {
  const dir = join(temp(t),"case");
  let programs = 0, timers = 0;
  const pairs = [];
  for (const { file,executable } of corpus(dir)) if (executable) {
    programs++;
    const path = join(dir,file);
    const result = await timerAlignment(gamma,path);
    if (!result) continue;
    assert.ok(["no-pair","analyzed"].includes(result.status),result.error ?? file);
    timers += result.timers.length;
    for (const f of fields(result)) {
      pairs.push([f.name,f.status]);
      const { bindings } = await compile(gamma,path);
      if (f.name === "saved.safe_until_ms") {
        assert.equal(f.stay.status,"proved");
        assert.ok(f.earlier.dueAtMs < f.earlier.instantMs);
        assert.ok(f.later.dueAtMs > f.later.instantMs);
        for (const e of [f.earlier,f.later]) verify(bindings.taskSchedulerMachine,result,e,v => v.safeUntilMs);
      } else if (f.name === "saved.safe_until") {
        assert.equal(f.earlier.dueAtMs - f.earlier.atMs,5000);
        assert.ok(f.earlier.dueAtMs < f.earlier.instantMs);
        verify(bindings.payoutFlowMachine,result,f.earlier,v => v.safeUntil);
      }
    }
  }
  assert.deepEqual([programs,timers],[22,8]);
  assert.deepEqual(pairs,[["saved.safe_until_ms","different"],["saved.safe_until","different"],["saved","equal"]]);
});

test("a timer one millisecond early or late, and a missing now hidden at time zero", async t => {
  for (const [delay,relation] of [[2999,"earlier"],[3001,"later"]]) {
    const { result,machine,f } = await check(t,appointment.replace("after 3s","after " + delay + "ms"));
    assert.deepEqual([f.status,f.arm.status],["different","open"]);
    const e = f[relation];
    assert.equal(e.phase,"arm");
    assert.equal(e.dueAtMs - e.instantMs,delay-3000);
    verify(machine,result,e,v => v);
  }
  const { result,machine,f } = await check(t,appointment.replace("now + 3s","3s"));
  assert.equal(f.later.instantMs,3000);
  assert.ok(f.later.atMs > 0);
  verify(machine,result,f.later,v => v);
});

test("date equality leaves eligibility at the exact boundary and late delivery independent", async t => {
  for (const [guard,tag] of [[">=","NoShow"],[">","Present"]]) {
    const { machine,f } = await check(t,appointment.replace("now >=","now " + guard));
    assert.deepEqual([f.status,f.arm.status,f.stay.status],["equal","proved","none"]);
    const clock = { ms:250 }, db = store(clock);
    try {
      const r = createRunner(machine,db,{});
      for (const id of ["event","timer"]) r.create(id,{});
      assert.equal(r.wake("timer").dueAtMs,3250);
      clock.ms = 3250;
      r.dispatch("event",{ kind:"CheckIn" });
      assert.equal(r.getState("event").state.tag,tag);
      clock.ms += 5000;
      assert.equal(r.getState("timer").state.tag,"Waiting");
      assert.equal((await r.pump("timer")).timersFired,1);
      assert.deepEqual(r.getState("timer").state,{ tag:"NoShow",value:3250 });
    } finally { db.close(); }
  }
});

const renew = `module Renew
version 1
type Deadline = Instant
type Slot { expires_at: Deadline }
event { Touch Renew }
states v1 { Waiting(Slot) terminal Gone }
fn end(t: Instant) -> Deadline { t + 2s + 1s }
machine Renew() {
  init() => enter Waiting(Slot { expires_at:end(now) })
  state Waiting(old) after 3s => Alarm {
    on Touch => stay Waiting(old with { expires_at:old.expires_at + 0 })
    on Renew => enter Waiting(Slot { expires_at: end(now) })
    on Alarm => enter Gone
  }
}`;

test("stay keeps the old generation, re-entry replaces it, even after restart", async t => {
  const good = await check(t,renew);
  assert.deepEqual([good.f.status,good.f.arm.status,good.f.stay.status],["equal","proved","proved"]);
  assert.deepEqual(Object.keys(good.f.observed).sort(),["arm","rearm","stay"]);
  const bad = renew.replace("old.expires_at + 0","end(now)").replace("expires_at: end(now)","expires_at: old.expires_at");
  const { dir,machine,result,f } = await check(t,bad);
  assert.deepEqual([f.status,f.arm.status,f.stay.status],["different","open","open"]);
  assert.equal(f.earlier.phase,"stay");
  assert.equal(f.earlier.before.timerId,f.earlier.timerId);
  assert.equal(f.later.phase,"rearm");
  assert.notEqual(f.later.before.timerId,f.later.timerId);
  for (const e of [f.earlier,f.later]) verify(machine,result,e,v => v.expiresAt);
  const clock = { ms:20 }, path = join(dir,"test.db");
  for (const [kind,id,saved,due] of [[null,1,3020,3020],["Touch",1,3021,3020],["Renew",2,3021,3022]]) {
    const db = store(clock,path);
    try {
      if (kind) db.dispatchEvent(machine,"t",{ kind });
      else db.createInstance(machine,"t",{});
      const [a] = db.findDueTimers("t",Number.MAX_SAFE_INTEGER);
      assert.deepEqual([a.timerId,db.getState("t").state.value.expiresAt,a.dueAtMs],[id,saved,due]);
    } finally { db.close(); }
    clock.ms++;
  }
});

test("retired timer stays are harmless, but an old deferred timer can change a new generation's saved date", async t => {
  const consumed = await check(t,appointment.replace("on Expired => { enter NoShow(deadline) }",
    "on Expired => { stay Waiting(now + 2s) }"));
  assert.deepEqual([consumed.f.status,consumed.f.stay.status],["equal","none"]);
  const clock = { ms:0 }, db = store(clock);
  try {
    const r = createRunner(consumed.machine,db,{});
    r.create("t",{});
    clock.ms = 3000;
    await r.pump("t");
    assert.deepEqual(r.getState("t").state,{ tag:"Waiting",value:5000 });
    assert.deepEqual(db.findDueTimers("t",Number.MAX_SAFE_INTEGER),[]);
  } finally { db.close(); }
  const { machine,result,f } = await check(t,`module Deferred
version 1
event { Next }
states v1 { First Waiting(Instant) terminal Done }
machine Deferred() {
  init() => enter First
  state First after 1s => Alarm {
    defer Alarm
    on Next => enter Waiting(now + 2s)
  }
  state Waiting(d) after 2s => Alarm {
    ignore Next
    on Alarm => stay Waiting(d + 1)
  }
}`);
  assert.deepEqual([f.status,f.arm.status,f.stay.status],["different","proved","open"]);
  assert.equal(f.earlier.phase,"replay");
  assert.deepEqual(f.earlier.replayed,[{ event:"Alarm",state:"Waiting" }]);
  assert.equal(f.earlier.timerId,2);
  assert.equal(f.earlier.dueAtMs+1,f.earlier.instantMs);
  verify(machine,result,f.earlier,v => v);
});

test("an unsupported expression, an unreachable arm and a stale proof never give equality", async t => {
  const opaque = appointment.replace("event {",`fn due(t: Instant) -> Instant {
    if "a" + "b" == "ab" { t + 3s } else { t + 2s }
  }
event {`).replace("now + 3s","due(now)");
  const { f,file } = await check(t,opaque);
  assert.ok(f.match);
  assert.equal(f.status,"open");
  const inaccessible = await check(t,appointment.replace("enter Waiting(now + 3s)",
    "if now < now { enter Waiting(now + 3s) } else { enter NoShow(now) }"));
  assert.equal(inaccessible.result.status,"no-replay");
  assert.equal(inaccessible.f.status,"open");
  assert.equal((await timerAlignment(gamma,file,inaccessible.result.program.digest)).status,"unverified");
});

test("review shows a lost equality with both dates and keeps different purposes separate",t => {
  const dir = temp(t);
  writeFileSync(join(dir,"old.gamma"),appointment);
  writeFileSync(join(dir,"late.gamma"),appointment.replace("after 3s","after 3001ms"));
  const out = join(dir,"proof");
  const both = invoke(dir,gamma,["review","old.gamma","late.gamma","--out",out]);
  assert.equal(both.status,1,both.stdout);
  assert.match(both.stdout,/SQLite found the timer due 1 ms later/);
  const r = JSON.parse(readFileSync(join(out,"report.json")));
  const {currentTimers:a,previousTimers:b} = r.evidence;
  assert.equal(fields(b)[0].status,"equal");
  assert.equal(fields(a)[0].status,"different");
  for (const [part,x] of [["current",a],["previous",b]]) {
    assert.equal(x.program.digest,r.evidence[part + "Induction"].digest);
    assert.equal(hash(readFileSync(join(out,part,x.proof.file))),x.proof.digest);
  }
  assert.ok(r.changes.some(c => c.kind === "timer-alignment" && c.to === "different" && c.basis === "SQLite"));
  assert.deepEqual(alignmentChanges(b,b),[]);
  assert.deepEqual(alignmentChanges(a,b),[]);
  assert.equal(alignmentChanges(b,{ status:"unverified" })[0].to,"open");

  for (const [file,match] of [["old",/proved equal on successful steps/],["late",/timer due 1 ms later/]]) {
    const p = invoke(dir,gamma,["review",file+".gamma"]);
    assert.equal(p.status,0,p.stdout);
    assert.match(p.stdout,match);
    assert.match(p.stdout,/delivery may be late/);
  }
});
