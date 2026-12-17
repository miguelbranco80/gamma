import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { printRenewals, timerRenewal } from "../../compiler/bin/model/timer-renewal.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

const simple = `module Wake
version 1
event { Reset }
states v1 { Waiting terminal Done }
machine Wake() {
  init() => enter Waiting
  state Waiting after 30ms => Elapsed {
    on Reset => enter Waiting
    on Elapsed => enter Done
  }
}`;

const dated = `module Wait
version 1
type Slot { until_ms: Instant }
event { Reset Extend }
states v1 { Waiting(Slot) terminal Done }
machine Wait() {
  init() => enter Waiting(Slot { until_ms: now + 30ms })
  state Waiting(slot) after 30ms => Elapsed {
    on Reset => if now >= slot.until_ms { enter Done } else { enter Waiting(slot) }
    on Extend => stay Waiting(slot)
    on Elapsed => enter Done
  }
}`;

async function check(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-renew-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"example.gamma");
  writeFileSync(file,source);
  const { bindings,digest } = await compile(gamma,file);
  const r = await timerRenewal(gamma,file,digest,dir);
  assert.equal(r.status,"analyzed",r.error);
  if (r.proof) {
    const smt = join(dir,r.proof.file);
    assert.equal(hash(readFileSync(smt)),r.proof.digest);
    const answers = execFileSync("z3",[smt],{encoding:"utf8"}).trim().split(/\r?\n/);
    assert.deepEqual(answers,r.proof.expected);
  }
  const machine = Object.values(bindings).find(v => v?.step && v?.protocol);
  const lines = [];
  printRenewals(r,line => lines.push(line));
  return { first:r.timers[0],r,machine,lines,dir,file };
}

// Independent execution, including reopening the store after every step.
// A sweep at each handoff rules out withholding a runnable old generation.
async function run(machine,dir,events,corrupt = false) {
  const dbPath = join(dir,corrupt ? "corrupt.db" : "healthy.db");
  const seen = [];
  let now = 0;
  for (const [i,[at,kind]] of events.entries()) {
    now = at;
    const store = new SqliteGammaStore({ dbPath,bootId:"restart-"+i,nowMs:() => now });
    const runner = createRunner(machine,store,{});
    try {
      if (!i) runner.create("a",{});
      else if (kind) assert.ok(runner.dispatch("a",{ kind }).accepted);
      if (corrupt && i === 1) store.db.exec("UPDATE timers SET due_at_ms=30 WHERE status='Active'");
      const stats = await runner.pump("a");
      const [timer] = store.findDueTimers("a",Number.MAX_SAFE_INTEGER);
      seen.push([stats.timersFired,runner.getState("a").state.tag,timer?.timerId,timer?.dueAtMs]);
    } finally { store.close(); }
  }
  return seen;
}

test("a clock-independent reset repeats with increasing time even across restarts", async t => {
  const { first,machine,dir,lines } = await check(t,simple);
  assert.equal(first.status,"renewable");
  assert.equal(first.repeat.periodMs,15);
  assert.ok(lines.some(line => line.includes("every 15 ms")));
  const events = [[0],...Array.from({length:40},(_,i) => [(i+1)*15,"Reset"]),[630],[631]];
  const expected = Array.from({length:41},(_,i) => [0,"Waiting",i+1,30+i*15]);
  expected.push([1,"Done",undefined,undefined],[0,"Done",undefined,undefined]);
  assert.deepEqual(await run(machine,dir,events),expected);
  const bad = await run(machine,dir,[[0],[15,"Reset"],[30]],true);
  assert.equal(bad[1][3],30);
  assert.deepEqual(bad[2],[1,"Done",undefined,undefined]);
});

test("staying, unreachable reentry and an unrelated changed build", async t => {
  const kept = await check(t,simple.replace("Reset => enter","Reset => stay"));
  assert.equal(kept.first.status,"fixed");
  assert.deepEqual(kept.first.keptBy,[{event:"Reset",line:8,routes:1}]);
  assert.deepEqual(kept.lines,["  Waiting · handling Reset leaves the due time of an active Elapsed unchanged."]);
  assert.deepEqual((await run(kept.machine,kept.dir,[[0],[15,"Reset"],[30]])).map(s => s[3]),[30,30,undefined]);
  const dead = await check(t,simple.replace("Reset => enter Waiting","Reset => if false { enter Waiting } else { stay Waiting }"));
  assert.equal(dead.first.status,"fixed");
  assert.equal(dead.first.keptBy,undefined);
  assert.deepEqual(dead.lines,[]);
  assert.equal(dead.r.proof.expected[dead.first.entry],"unsat");
  assert.equal((await timerRenewal(gamma,kept.file,dead.r.digest)).status,"unverified");
});

test("a strict cutoff has an attainable last millisecond even if multiple calls rearm", async t => {
  const { first,machine,dir } = await check(t,dated);
  assert.equal(first.status,"bounded");
  assert.deepEqual(first.cutoff,{field:"saved.until_ms",strict:true});
  const s = first.sample;
  assert.deepEqual(s.moves.map(m => [m.atMs,m.timerId,m.dueAtMs]),[[15,2,45],[29,3,59]]);
  assert.equal(s.latestResetMs,59);
  assert.deepEqual([s.noCaller.state,s.atOriginal.state,s.afterFiring],["Done","Waiting","Done"]);
  const events = [[0],[15,"Reset"],[29,"Reset"],[30],[59]];
  assert.deepEqual((await run(machine,dir,events)).map(s => s[0]),[0,0,0,0,1]);
  const inclusive = await check(t,dated.replace("now >=","now >"));
  assert.equal(inclusive.first.cutoff.strict,false);
  assert.equal(inclusive.first.sample.moves.at(-1).dueAtMs,60);
});

test("a stay by another caller can replenish the clock, so the bound must disappear", async t => {
  const changed = dated.replace("stay Waiting(slot)","stay Waiting(slot with { until_ms: now + 30ms })");
  const { first,machine,dir } = await check(t,changed);
  assert.equal(first.status,"open");
  assert.equal(first.cutoff,undefined);
  assert.ok(first.sample);
  const events = [[0],[15,"Extend"],[29,"Reset"],[35,"Extend"],[55,"Reset"]];
  assert.equal((await run(machine,dir,events)).at(-1)[3],85);
});

test("a countdown bounds the number of resets, a refill invalidates that proof", async t => {
  const source = simple.replace("Waiting terminal","Waiting(Nat) terminal")
    .replace("init() => enter Waiting","init() => enter Waiting(3)").replace("state Waiting after","state Waiting(n) after")
    .replace("on Reset => enter Waiting","on Reset => if n > 0 { enter Waiting(n - 1) } else { stay Waiting(n) }");
  const { first,machine,dir } = await check(t,source);
  assert.equal(first.status,"bounded");
  assert.equal(first.count,"saved");
  const actual = await run(machine,dir,[[0],[15,"Reset"],[30,"Reset"],[45,"Reset"],[60,"Reset"],[75]]);
  assert.deepEqual(actual.map(s => s[3]),[30,45,60,75,75,undefined]);
  assert.equal((await check(t,source.replace("stay Waiting(n)","stay Waiting(3)"))).first.status,"open");
});

test("an increasing saved date or no positive interval keeps repetition open", async t => {
  const { first } = await check(t,dated.replace("enter Waiting(slot)","enter Waiting(slot with { until_ms: now + 30ms })"));
  assert.equal(first.status,"open");
  assert.equal(first.sample.moves.length,2);
  assert.equal(first.repeat,undefined);
  const tiny = await check(t,simple.replace("30ms","1ms"));
  assert.equal(tiny.first.status,"open");
  assert.equal(tiny.first.sample,undefined);
  assert.ok(tiny.r.gaps.includes("no confirmed later generation"));
});

test("the stripped scheduler has a reset limit even while a child request is pending", async t => {
  const { first,r } = await check(t,stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  assert.equal(first.status,"bounded");
  assert.deepEqual(first.cutoff,{field:"saved.safe_until_ms",strict:true});
  assert.equal(first.sample.moves.at(-1).pending,1);
  assert.equal(first.sample.latestResetMs,first.sample.cutoffMs+29999);
  assert.equal(r.timers[1].status,"fixed");
});

test("a caller payload can close a recurrence, reading the clock anywhere in its handler keeps it open", async t => {
  const source = simple.replace("event { Reset }","event { Reset(String) }")
    .replace("Reset => enter Waiting",'Reset(s) => if s == "again" { enter Waiting } else { enter Done }');
  const r = await check(t,source);
  assert.equal(r.first.status,"renewable");
  assert.deepEqual(r.first.sample.event,{ kind:"Reset",payload:"again" });
  const changed = source.replace("else { enter Done }","else { let t = now enter Done }");
  const guarded = await check(t,changed);
  assert.equal(guarded.first.status,"open");
  assert.equal(guarded.first.sample.moves.length,2);
});

test("an immutable caller deadline can also bound a timer with no saved fields", async t => {
  const source = simple.replace("machine Wake()","machine Wake(limit: Instant)")
    .replace("Reset => enter Waiting","Reset => if now < limit { enter Waiting } else { enter Done }");
  const r = await check(t,source);
  assert.deepEqual(r.first.cutoff,{ field:"start.limit",strict:true });
});
