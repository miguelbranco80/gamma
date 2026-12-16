import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";
import { timerAlignment } from "../../compiler/bin/model/timer-alignment.mjs";
import { timerBoundaries } from "../../compiler/bin/model/timer-boundaries.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const app = stripped("04-bench/exp6-first-use/appointments/main.gamma");
const changeGuard = guard => app.replace("now >= deadline",guard);
const possible = row => Object.values(row.zones).map(c => c.possible.join("/"));

async function check(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-eligibility-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  const { bindings,digest } = await compile(gamma,file);
  const a = await timerAlignment(gamma,file,digest,dir);
  assert.equal(a.status,"analyzed",a.error);
  const result = await timerBoundaries(gamma,file,a,dir);
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.program.digest,digest);
  const proof = join(dir,result.proof.file);
  assert.equal(hash(readFileSync(proof)),result.proof.digest);
  assert.equal(result.proof.alignment,a.proof.digest);
  const z3 = spawnSync("z3",[proof],{ encoding:"utf8",timeout:5000 });
  assert.equal(z3.status,0,z3.stderr);
  assert.deepEqual(z3.stdout.trim().split(/\r?\n/),result.proof.expected);
  return { file,bindings,a,result,row:result.handlers[0] };
}

// Independent runner, no scripted prefix helper. The timer row is due
// before a caller can race a late worker, regardless of delivery order.
async function runVisit(bindings,at,timerFirst) {
  let now = 0;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"independent",nowMs:() => now });
  try {
    const r = createRunner(bindings.appointmentMachine,db,{});
    r.create("v",{});
    now = at;
    if (timerFirst) assert.equal((await r.pump("v")).timersFired,1);
    r.dispatch("v",{ kind:"CheckIn" });
    if (!timerFirst && at >= 3000) assert.equal((await r.pump("v")).timersFired,0);
    const state = r.getState("v").state;
    return { to:state.tag,view:bindings.appointmentViews.v1(state).status };
  } finally { db.close(); }
}

test("before, at and after. A strict guard changes the tie while equality alone fails only late", async t => {
  for (const [guard,tags,race] of [
    ["now >= deadline",["Present","NoShow","NoShow"],null],
    ["now > deadline",["Present","Present","NoShow"],3000],
    ["now == deadline",["Present","NoShow","Present"],3001],
  ]) {
    const { file,bindings,row,result } = await check(t,changeGuard(guard));
    assert.equal(row.aligned,true);
    assert.deepEqual(possible(row),tags);
    assert.ok(Object.values(row.zones).every(c => c.status === "forced" && c.observed === 1));
    const baseline = await orderSamples(gamma,file);
    assert.equal(baseline.explored.different,Number(race === 3000));
    const times = row.samples[0].times;
    assert.deepEqual(times.map(p => p.atMs),[2999,3000,3001]);
    assert.deepEqual(times.map(p => p.to),tags);
    for (const p of times) {
      const { to,view } = await runVisit(bindings,p.atMs,false);
      assert.equal(to,p.to);
      assert.equal(view,result.outcomes[p.outcome].views.v1.status);
      if (p.atMs < 3000) { assert.equal(p.order,undefined); continue; }
      const first = await runVisit(bindings,p.atMs,true);
      assert.equal(first.view,"no-show");
      assert.equal(!!p.order.change,p.atMs === race);
      if (p.atMs === race)
        assert.deepEqual(p.order.change,{ path:"views.v1.status",before:first.view,after:view });
    }
    assert.equal(result.explored.compared,2);
    assert.equal(result.explored.skipped,0);
  }
});

test("the source solver finds a late exception missed at the tie and one millisecond later", async t => {
  const { file,bindings,row,result } = await check(t,changeGuard("now >= deadline && now != deadline + 17"));
  assert.equal((await orderSamples(gamma,file)).explored.different,0);
  assert.deepEqual(possible(row),["Present","NoShow","NoShow/Present"]);
  assert.equal(row.zones.after.status,"open");
  assert.ok(result.explored.queries > 0);
  const [point] = row.samples[0].times.filter(p => p.order?.change);
  assert.equal(point.atMs,3017);
  const a = await runVisit(bindings,3017,true), b = await runVisit(bindings,3017,false);
  assert.deepEqual([a.view,b.view],["no-show","checked-in"]);
  assert.deepEqual(point.order.outcomes.map(i => result.outcomes[i].views.v1.status),[a.view,b.view]);
});

test("a fixed tag does not guarantee a view, and a different tag need not affect a view", async t => {
  const sameTag = await check(t,`module Visit
version 1
event { CheckIn }
states v1 { Waiting(Instant) terminal Done(Bool) }
machine Visit() {
  init() => enter Waiting(now + 3s)
  state Waiting(end) after 3s => Timeout {
    on CheckIn => enter Done(now != end)
    on Timeout => enter Done(false)
  }
}
view v1 -> Bool { Waiting(d) => false Done(b) => b }`);
  assert.deepEqual(possible(sameTag.row),["Done","Done","Done"]);
  const last = sameTag.row.samples[0].times.at(-1);
  assert.deepEqual(last.order.change,{ path:"views.v1",before:false,after:true });
  const hidden = await check(t,changeGuard("now == deadline").replace('"checked-in"','"no-show"'));
  assert.deepEqual(possible(hidden.row),["Present","NoShow","Present"]);
  assert.equal(hidden.result.explored.different,0);
});

test("caller payloads can leave an open choice. At a zero delay the before case stays conditional", async t => {
  const typed = changeGuard("now >= deadline && allowed").replace("  CheckIn\n","  CheckIn(Bool)\n")
    .replace("on CheckIn =>","on CheckIn(allowed) =>");
  const { row } = await check(t,typed);
  assert.deepEqual(possible(row),["Present","NoShow/Present","NoShow/Present"]);
  assert.deepEqual(new Set(row.samples.map(s => s.event.payload)),new Set([false,true]));
  assert.deepEqual(new Set(row.samples.map(s => s.times[1].to)),new Set(["NoShow","Present"]));
  const zero = await check(t,app.replaceAll("3s","0ms"));
  assert.equal(zero.row.zones.before.status,"conditional");
  assert.equal(zero.row.zones.before.observed,0);
  assert.equal(zero.row.zones.at.observed,1);
  assert.equal(zero.row.zones.after.observed,1);
});

test("a forced branch can trap before it commits. No occurrence is claimed", async t => {
  const broken = app.replace("        enter NoShow(deadline)","        enter NoShow(deadline + (1 / (now - deadline)))");
  const { bindings,row,result } = await check(t,broken);
  assert.equal(row.zones.at.status,"conditional");
  assert.equal(row.zones.at.observed,0);
  assert.ok(result.gaps.some(g => g.includes("division by zero")));
  await assert.rejects(runVisit(bindings,3000,false),/division by zero/);
});

test("an active due date and a different saved instant never share a proof", async t => {
  const { file,a,row } = await check(t,app.replace("now + 3s","3s"));
  assert.equal(row.aligned,false);
  const s = row.samples.find(s => s.dueAtMs > s.instantMs);
  const [start] = a.traces[s.alignmentTrace];
  assert.ok(start.atMs > 0);
  assert.equal(s.dueAtMs,3000+start.atMs);
  assert.equal(s.times.find(p => p.saved === "at").due,"before");
  assert.equal(s.times.find(p => p.due === "at").saved,"after");
  writeFileSync(file,app);
  assert.equal((await timerBoundaries(gamma,file,a)).status,"unverified");
});

test("scheduler RetryChild depends on the saved cutoff. A short safe window expires before its alarm", async t => {
  const { result,bindings } = await check(t,stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  const r = result.handlers.find(h => h.event === "RetryChild");
  assert.equal(r.aligned,false);
  assert.deepEqual(possible(r),["Running","Draining","Draining"]);
  const sample = r.samples.find(s => s.instantMs < s.dueAtMs);
  assert.ok(sample);
  for (const p of sample.times.filter(p => p.due === "before")) {
    let now = 0;
    const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"independent",nowMs:() => now });
    try {
      const m = bindings.taskSchedulerMachine;
      db.createInstance(m,"job",{ taskId:"t",childId:"c",safeWindowMs:{ tag:"Some",value:sample.instantMs } });
      assert.equal(db.findDueTimers("job",Number.MAX_SAFE_INTEGER)[0].dueAtMs,sample.dueAtMs);
      now = p.atMs;
      db.dispatchEvent(m,"job",{ kind:"RetryChild" });
      assert.equal(db.getState("job").state.tag,p.to);
    } finally { db.close(); }
  }
});

test("single-file orders and a release comparison answer different questions", async t => {
  const dir = mkdtempSync(join(tmpdir(),"gamma-date-review-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const edited = changeGuard("now >= deadline && now != deadline + 17");
  writeFileSync(join(dir,"base.gamma"),app);
  writeFileSync(join(dir,"candidate.gamma"),edited);
  const single = invoke(dir,gamma,["review","candidate.gamma"]);
  assert.equal(single.status,0,single.stdout);
  assert.match(single.stdout,/before → Present, at → NoShow, after → open/);
  assert.match(single.stdout,/3017 ms · views.v1.status · Expired first "no-show", CheckIn first "checked-in"/);
  const pair = invoke(dir,gamma,["review","base.gamma","candidate.gamma","--json"]);
  assert.equal(pair.status,1,pair.stdout);
  const r = JSON.parse(pair.stdout);
  assert.equal(r.status,"changed");
  const { previousBoundaries:before, currentBoundaries:after, sourceReplay } = r.evidence;
  assert.equal(before.handlers[0].zones.after.status,"forced");
  assert.equal(after.handlers[0].zones.after.status,"open");
  assert.ok(r.changes.some(c => c.kind === "timer-boundary" && c.zone === "after" && c.basis === "source"));
  assert.deepEqual([sourceReplay.change.atMs,sourceReplay.change.path,sourceReplay.change.before,sourceReplay.change.after],
    [3017,"views.v1.status","no-show","checked-in"]);
});

test("seven guard changes include a changed cutoff with no competing order",async t => {
  let ties = 0, races = 0;
  for (const [guard,tie,race] of [
    ["now > deadline",1,1],["now == deadline",0,1],["now >= deadline && now != deadline + 17",0,1],
    ["now < deadline",1,1],["now >= deadline - 1",0,0],["now == now",0,0],["now != now",1,1],
  ]) {
    const { file,bindings,row,result } = await check(t,changeGuard(guard));
    assert.equal(Number((await orderSamples(gamma,file)).explored.different > 0),tie,guard);
    assert.equal(Number(result.explored.different > 0),race,guard);
    ties += tie;
    races += race;
    for (const p of row.samples[0].times) {
      const a = await runVisit(bindings,p.atMs,false);
      assert.equal(p.to,a.to);
      if (p.atMs < 3000) continue;
      const b = await runVisit(bindings,p.atMs,true);
      assert.equal(Boolean(p.order.change),a.view !== b.view);
    }
    if (guard === "now >= deadline - 1") {
      assert.equal((await runVisit(bindings,2999,false)).to,"NoShow");
      assert.equal(row.zones.before.status,"open");
    }
  }
  assert.deepEqual([ties,races],[3,5]);
});
