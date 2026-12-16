import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { timerRenewal } from "../../compiler/bin/model/timer-renewal.mjs";
import { printTimerPaths, timerPaths } from "../../compiler/bin/model/timer-paths.mjs";
import { stripped,invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const captions = stripped("04-bench/auto-holdout/field/subtitle/app.gamma");
const scales = stripped("04-bench/automatic/scales.gamma");
const scheduler = stripped("04-bench/exp1-scheduler/scheduler.gamma");
const reenter = s => s.replace("stay Checking","enter Checking");

async function check(t,source,status = "analyzed") {
  const dir = mkdtempSync(join(tmpdir(),"gamma-timer-paths-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  const { bindings,digest } = await compile(gamma,file);
  const r = await timerPaths(gamma,file,digest,dir);
  assert.equal(r.status,status,r.error);
  if (r.proof) {
    const path = join(dir,r.proof.file);
    assert.equal(hash(readFileSync(path)),r.proof.digest);
    const expected = execFileSync("z3",[path],{ encoding:"utf8" }).trim().split(/\r?\n/);
    assert.deepEqual(expected,r.proof.expected);
  }
  const machine = Object.values(bindings).find(m => m?.step && m?.protocol);
  const lines = [];
  printTimerPaths(r,line => lines.push(line));
  return { r,row:r.timers[0],machine,file,dir,lines };
}

// Independent inputs, ordinary runner, no search or replay helper. Both
// adapters really get called. Supply both valid answers before timeout.
async function both(machine) {
  let now = 0;
  const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"test",nowMs:() => now });
  try {
    const replies = [];
    const runner = createRunner(machine,store,{ execSend(claim) {
      const slot = Promise.withResolvers();
      replies.push({ kind:claim.kind,resolve:slot.resolve });
      return slot.promise;
    } });
    runner.create("film",{ cut:"season",english:"en",french:"fr" });
    now = 4000;
    const pump = runner.pump("film");
    assert.deepEqual(replies.map(c => c.kind),["Catalog.locate.english","Catalog.locate.french"]);
    now = 11999;
    replies[0].resolve({ tag:"Found",value:{ cut:"season",file:"en",at:210 } });
    await setImmediate();
    replies[1].resolve({ tag:"Found",value:{ cut:"season",file:"fr",at:200 } });
    await pump;
    const timers = store.db.prepare("SELECT timer_id, due_at_ms, status FROM timers ORDER BY timer_id")
      .all().map(r => [r.timer_id,r.due_at_ms,r.status]);
    const requests = store.db.prepare("SELECT kind, status FROM outbox ORDER BY attempt_id")
      .all().map(r => [r.kind,r.status]);
    const state = () => runner.getState("film").state.tag;
    const seen = [state()];
    if (state() === "Checking") for (now of [12000,23999]) {
      await runner.pump("film");
      seen.push(state());
    }
    return { timers,requests,seen };
  } finally { store.close(); }
}

test("one reply can postpone the alarm to its proved bound and cancel a sibling already at the adapter", async t => {
  const original = await check(t,captions);
  assert.deepEqual(original.r.timers,[]);
  const before = await both(original.machine);
  assert.deepEqual(before.seen,["Queued"]);
  assert.deepEqual(before.requests.slice(1),[["Catalog.locate.french","Settled"],["Feed.attach","Pending"]]);
  const { row,machine,lines,file,dir } = await check(t,reenter(captions));
  const run = invoke(dir,gamma,["review",file,"--out","check"]);
  assert.equal(run.status,0,run.stderr);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"check/report.json")));
  assert.equal(e.currentTimerPaths.status,"analyzed",e.currentTimerPaths.error);
  assert.equal(e.currentTimerPaths.timers[0].sample.replacement.dueAtMs,23999);
  assert.match(run.stdout,/french #2 Cancelled after handoff/);
  assert.equal((await timerRenewal(gamma,file)).timers[0].status,"fixed");
  assert.equal(row.status,"bounded");
  assert.deepEqual(row.cutoff,{ field:"saved.deadline",marginMs:1 });
  const s = row.sample;
  assert.deepEqual([s.history[1].claimAtMs,s.history[1].atMs],[4000,11999]);
  assert.deepEqual([s.start.dueAtMs,s.replacement.dueAtMs,s.upperMs],[12000,23999,23999]);
  assert.deepEqual([s.without.state,s.atOriginal.state,s.afterFiring],["Held","Checking","Held"]);
  assert.deepEqual(s.cancelled,[{ attemptId:2,kind:"Catalog.locate.french",handedOff:true }]);
  assert.ok(lines.some(s => s.includes("reached the bound")));
  assert.ok(lines.some(s => s.includes("claimed request #1 at 4000 ms")));
  assert.ok(lines.some(s => s.includes("Found at 11999 ms")));
  assert.ok(lines.some(s => s.includes("fired at 23999 ms and reached Held")));
  const actual = await both(machine);
  assert.deepEqual(actual.timers,[[1,12000,"Cancelled"],[2,23999,"Active"]]);
  assert.deepEqual(actual.requests,[["Catalog.locate.english","Settled"],["Catalog.locate.french","Cancelled"]]);
  assert.deepEqual(actual.seen,["Checking","Checking","Held"]);
});

test("headroom on a timed reply tightens the due date and the worker can still attain it", async t => {
  assert.deepEqual((await check(t,scales)).lines,[]);
  const { row,file } = await check(t,reenter(scales));
  assert.equal(row.cutoff.marginMs,4);
  const s = row.sample;
  assert.deepEqual([s.history[1].claimAtMs,s.history[1].atMs,s.history[1].event.payload],[6,7,3127]);
  assert.deepEqual([s.start.dueAtMs,s.replacement.dueAtMs,s.upperMs],[11,18,18]);
  assert.equal((await timerPaths(gamma,file,"wrong digest")).status,"unverified");
});

test("the scheduler still has a cutoff through a timeout and retry, changing a reply can lose it", async t => {
  const { row } = await check(t,scheduler);
  assert.deepEqual(row.cutoff,{ field:"saved.safe_until_ms",marginMs:1 });
  assert.deepEqual(row.sample.steps.map(s => s.event),["ChildRuntime.run_child::TimedOut","RetryChild"]);
  assert.deepEqual(row.sample.cancelled,[{ attemptId:2,kind:"ChildRuntime.probe_child",handedOff:false }]);
  const retry = await check(t,scheduler.replace("stay Running(r with","enter Running(r with"));
  assert.deepEqual(retry.row.sample.steps.map(s => s.event),["ChildRuntime.run_child::TimedOut","ChildRuntime.probe_child::NotFound"]);
  assert.deepEqual(retry.row.cutoff,row.cutoff);
  const changed = scheduler.replace('emit Host.log("child_probing", task_id)\n      stay Running(r)',
    'emit Host.log("child_probing", task_id)\n      enter Running(r)');
  const { row:probe,file } = await check(t,changed);
  assert.equal((await timerRenewal(gamma,file)).timers[0].status,"bounded");
  assert.equal(probe.status,"open");
  assert.equal(probe.cutoff,undefined);
  assert.deepEqual([probe.sample.start.dueAtMs,probe.sample.replacement.dueAtMs],[30000,40000]);
});

const roundTrip = `module Wake
version 1
type Ticket { end_ms: Instant }
event { Reset Continue }
states v1 { Waiting(Ticket) Side(Instant) terminal Done }
machine Wake() {
  init() => enter Waiting(Ticket { end_ms: now + 30ms })
  state Waiting(w) after 30ms => Elapsed {
    defer Reset
    on Continue => enter Side(w.end_ms)
    on Elapsed => enter Done
  }
  state Side(end) {
    ignore Continue
    on Reset => if now >= end { enter Done } else { enter Waiting(Ticket { end_ms: end }) }
  }
}`;

test("a deferred event returns through another state, including a restart with a nonempty FIFO", async t => {
  const { row,machine,dir } = await check(t,roundTrip);
  assert.deepEqual(row.states,["Waiting","Side"]);
  assert.deepEqual(row.cutoff,{ field:"saved.end_ms",marginMs:1 });
  assert.equal(row.sample.upperMs,59);
  assert.equal(row.sample.replacement.dueAtMs,59);
  assert.deepEqual(row.sample.steps.map(s => [s.phase,s.event,s.deferred]),
    [["Step","Reset",true],["Step","Continue",false],["Replay","Reset",false]]);
  const seen = [];
  for (const [i,[now,kind]] of [[0],[5,"Reset"],[29,"Continue"],[30],[59]].entries()) {
    const store = new SqliteGammaStore({ dbPath:join(dir,"trip.db"),bootId:"boot-"+i,nowMs:() => now });
    try {
      const runner = createRunner(machine,store,{});
      if (!i) runner.create("m",{});
      else if (kind) assert.ok(runner.dispatch("m",{ kind }).accepted);
      const stats = await runner.pump("m");
      seen.push([runner.getState("m").state.tag,stats.timersFired,store.findDueTimers("m",Number.MAX_SAFE_INTEGER)[0]?.dueAtMs]);
    } finally { store.close(); }
  }
  assert.deepEqual(seen,[["Waiting",0,30],["Waiting",0,30],["Waiting",0,59],["Waiting",0,59],["Done",1,undefined]]);
  const ordinary = await check(t,roundTrip.replace("defer Reset","ignore Reset"));
  assert.deepEqual(ordinary.row.sample.steps.map(s => s.state),["Side","Waiting"]);
  const refill = await check(t,roundTrip.replace("enter Side(w.end_ms)","enter Side(now + 30ms)"));
  assert.equal(refill.row.status,"open");
  assert.equal(refill.row.cutoff,undefined);
});

test("all routes must conserve the budget, including stays in the intervening state", async t => {
  const counted = `module Meter
version 1
event { Start Finish Add }
states v1 { Waiting(Nat) Side(Nat) terminal Done }
machine Meter() {
  init() => enter Waiting(3)
  state Waiting(n) after 30ms => Elapsed {
    ignore Finish, Add
    on Start => enter Side(n)
    on Elapsed => enter Done
  }
  state Side(n) {
    ignore Start
    on Add => stay Side(n)
    on Finish => if n > 0 { enter Waiting(n - 1) } else { enter Done }
  }
}`;
  const { row } = await check(t,counted);
  assert.equal(row.count,"saved");
  assert.equal(row.sample.replacement.state.value,2);
  const changed = await check(t,counted.replace("stay Side(n)","stay Side(n + 1)"));
  assert.equal(changed.row.status,"open");
  assert.equal(changed.row.count,undefined);
});

test("a fired alarm, an unreachable return, and a reset at the same time are not later replacements", async t => {
  const fired = await check(t,stripped("04-bench/automatic/observatory.gamma"));
  assert.deepEqual(fired.r.timers,[]);
  const never = await check(t,roundTrip.replace("now >= end","true"));
  assert.equal(never.row.sample,undefined);
  assert.deepEqual(never.lines,[]);
  const tiny = await check(t,roundTrip.replaceAll("30ms","1ms"));
  assert.equal(tiny.row.sample,undefined);
  assert.deepEqual(tiny.lines,[]);
});

test("a corrupted replacement date in SQLite stops confirmation", async t => {
  const original = SqliteGammaStore.prototype.findDueTimers;
  t.mock.method(SqliteGammaStore.prototype,"findDueTimers",function(...args) {
    this.db.exec("UPDATE timers SET due_at_ms=11 WHERE timer_id>1 AND status='Active'");
    return original.call(this,...args);
  });
  const { row,r } = await check(t,reenter(scales),"disagreement");
  assert.match(r.disagreement.error,/active timer/);
  assert.equal(row.sample,undefined);
});

test("an intervening stay can admit a reset that the previous saved date excluded", async t => {
  const rolling = `module Extend
version 1
event { Reset Extend }
states v1 { Waiting(Instant) terminal Done }
machine Extend() {
  init() => enter Waiting(now + 30ms)
  state Waiting(end) after 30ms => Elapsed {
    on Elapsed => enter Done
    on Extend => stay Waiting(now + 30ms)
    on Reset => if now >= end { enter Done } else { enter Waiting(end) }
  }
}`;
  const { row,machine } = await check(t,rolling);
  assert.equal(row.status,"open");
  const s = row.sample;
  assert.equal(s.extension.field,"saved");
  assert.equal(s.extension.fromMs,30);
  assert.ok(s.extension.toMs > 30);
  assert.ok(s.replacement.atMs >= 30 && s.replacement.dueAtMs >= 60);
  assert.deepEqual(s.steps.map(x => x.event),["Extend","Reset"]);
  for (const extend of [false,true]) {
    let now = 0;
    const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"test",nowMs:() => now });
    try {
      const runner = createRunner(machine,store,{});
      runner.create("a",{});
      now = 15;
      runner.dispatch("a",{ kind:"Reset" });
      now = 20;
      if (extend) runner.dispatch("a",{ kind:"Extend" });
      assert.equal(store.findDueTimers("a",100)[0].dueAtMs,45);
      now = 30;
      runner.dispatch("a",{ kind:"Reset" });
      assert.equal(runner.getState("a").state.tag,extend ? "Waiting" : "Done");
      assert.equal(store.findDueTimers("a",100)[0]?.dueAtMs,extend ? 60 : undefined);
    } finally { store.close(); }
  }
  const fixed = await check(t,rolling.replace("stay Waiting(now + 30ms)","stay Waiting(end)"));
  assert.deepEqual(fixed.r.timers,[]);
});

test("another state's timer can reuse the event name and defeat a caller cutoff", async t => {
  const { row,machine } = await check(t,`module Shared
version 1
event { Again Leave }
states v1 { Waiting(Instant) Side(Instant) terminal Done }
machine Shared() {
  init() => enter Waiting(now + 30ms)
  state Waiting(end) after 30ms => Elapsed {
    ignore Again
    on Leave => enter Side(end)
    on Elapsed => enter Done
  }
  state Side(end) after 2ms => Elapsed {
    ignore Leave
    on Again => if now >= end { enter Done } else { enter Waiting(end) }
    on Elapsed => enter Waiting(now + 30ms)
  }
}`);
  assert.equal(row.status,"open");
  assert.equal(row.cutoff,undefined);
  const s = row.sample;
  assert.deepEqual([s.start.timerId,s.history[2].event.timerId,s.replacement.timerId],[1,2,3]);
  let now = 0;
  const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"test",nowMs:() => now });
  try {
    const runner = createRunner(machine,store,{});
    runner.create("a",{});
    for (let i = 0; i < 16; i++) {
      runner.dispatch("a",{ kind:"Leave" });
      now += 2;
      assert.equal((await runner.pump("a")).timersFired,1);
      assert.equal(runner.getState("a").state.tag,"Waiting");
    }
    // The guarded return alone would imply 30 + 29 ms.
    const [active] = store.findDueTimers("a",100);
    assert.deepEqual([active.timerId,active.dueAtMs],[33,62]);
  } finally { store.close(); }
});
