import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { load } from "../../compiler/bin/core/load.mjs";
import { executable } from "../../compiler/bin/core/replay.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { checkWake,wakeProbe } from "../../compiler/bin/core/eligibility.mjs";
import { attempts, product } from "../../compiler/bin/core/graph.mjs";
import { z3 } from "../../compiler/bin/core/proof.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { pending } from "../../compiler/bin/core/world.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const machine = `module Station
version 1
event { Reopen }
external Air { send readonly probe(timeout: Duration) -> Read | TimedOut }
states v1 { Ready terminal Done }
machine Station() uses Air {
  init() => {
    send Air.probe(timeout: 1s)
    send Air.probe(timeout: 1s)
    enter Ready
  }
  state Ready after 1s => Bell {
    on Air.probe::Read => stay Ready
    on Air.probe::TimedOut => { send Air.probe(timeout: 2s) stay Ready }
    on Bell => stay Ready
    on Reopen => enter Ready
  }
}`;

test("reply, stay, same-state entry and timer consumption share a runtime relation", t => {
  const file = fixture(t,machine).file;
  const graph = attempts(inductionPlan(gamma,file,undefined,{events:true}));
  const model = product(graph);
  const live = pending("Air.probe"), armed = "@armed";
  const step = trigger => model.steps.find(s=>s.h.event===trigger);
  function check(event, n, active, next, armedAfter) {
    const { pre, post, guard } = step(event);
    const test = `(and ${guard} (= ${pre[live]} ${n}) (= ${pre[armed]} ${active}))`;
    const goal = `(and (= ${post[live]} ${next ?? 0}) (= ${post[armed]} ${armedAfter}))`;
    const answer = z3(model.header+`(assert ${test})(check-sat)(assert (not ${goal}))(check-sat)`);
    assert.equal(answer,next === null ? "unsat\nunsat" : "sat\nunsat",event);
  }
  check(null,0,false,2,true);
  check("Air.probe::Read",2,true,1,true);
  check("Air.probe::Read",1,true,0,true);
  check("Air.probe::Read",0,true,null,true);
  check("Air.probe::TimedOut",1,true,1,true);
  check("Bell",2,true,2,false);
  check("Bell",2,false,null,false);
  check("Reopen",2,false,0,true);
  assert.throws(()=>product(graph,{registers:{[live]:{type:"Int",initial:"4"}}}),/overwrote/);
  assert.throws(()=>product(graph,{registers:{},move:()=>({updates:{[armed]:"true"}})}),/Invalid observer/);
});

test("the live adapter suspends recovery per generation even when the lease and timer coincide",async t=>{
  const {dir,file} = fixture(t,machine);
  const p = await executable(gamma,file,load(gamma,file).graph.plan);
  const dbPath = join(dir,"station.db"), id = "station", probe = wakeProbe();
  let now = 0;
  const store = new SqliteGammaStore({dbPath,bootId:"first",nowMs:()=>now,leaseDurationMs:1000});
  const jobs = [];
  const runner = createRunner(p.machine,store,{execSend(claim) {
    const pending = Promise.withResolvers();
    jobs.push({claim,...pending});
    return pending.promise;
  }});
  runner.create(id,{});
  probe.sample(store,id,"launch");
  const round = assert.rejects(runner.pump(id),/lost signal/);
  try {
    assert.equal(jobs.length,2);
    probe.sample(store,id,"held",jobs.map(c=>c.claim));
    jobs[0].reject(Error("lost signal"));
    await setImmediate();
    now = 999;
    probe.sample(store,id,"tie",[jobs[1].claim]);
    now++;
    probe.sample(store,id,"due",[jobs[1].claim]);
  } finally {
    for (const job of jobs) job.resolve({tag:"Read"});
    await round;
    store.close();
  }
  const other = new SqliteGammaStore({dbPath,bootId:"second",nowMs:()=>now});
  let cuts;
  try { cuts = probe.reopen(other,id); } finally { other.close(); }
  const [launch,held,tie,due,reopened] = cuts.map(checkWake);
  assert.equal(launch.wake.reason,"pending_outbox");
  assert.equal(held.held,2);
  assert.deepEqual(tie.wake,{kind:"DueAt",timerName:"Bell",dueAtMs:1000});
  assert.equal(due.wake.reason,"abandoned_dispatched");
  assert.equal(due.due[0].name,"Bell");
  assert.deepEqual(due.recovery.map(c=>c.attemptId),[jobs[0].claim.attemptId]);
  assert.equal(reopened.held,0);
  assert.deepEqual(reopened.recovery,due.recovery);
  for (const [index,edit,reason] of [
    [2,c=>c.wake.timerName="outbox_lease",/wake advice/],
    [3,c=>c.due=[],/due timers/],
    [3,c=>c.reservations[0][1]++,/recoverable claims/],
    [4,c=>c.recovery=[],/recoverable claims/]
  ]) {
    const c = structuredClone(cuts[index]);
    edit(c);
    assert.throws(()=>checkWake(c),reason);
  }
});

test("an incorrect idle answer on a real launch blocks a requested check",async t=>{
  const {file} = fixture(t,machine);
  const proto = SqliteGammaStore.prototype, wake = proto.deriveWake;
  t.mock.method(proto,"deriveWake",function(id) {
    const actual = wake.call(this,id);
    return actual.reason === "pending_outbox" ? {kind:"Blocked"} : actual;
  });
  const r = await review(gamma,file,{required:["start"]});
  assert.equal(r.status,"unverified");
  assert.match(r.failures[0].reason,/Different wake advice at step revision 1/);
});

test("two writes from one decision count as distinct only with two durable attempt IDs",async t=>{
  const live = machine.replace("readonly ","").replace("Read | TimedOut","Read | TimedOut | UncertainCrash")
    .replace("on Air.probe::Read","on Air.probe::{Read | UncertainCrash}");
  const {file} = fixture(t,live), id = "issue/Air.probe/repeat";
  const r = await review(gamma,file,{required:[id]});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const [u] = r.subjects;
  const e = u.questions.find(q=>q.id === id).executions[0];
  assert.deepEqual([e.firstDecision,e.decision,e.stage],[1,1,"publication"]);
  assert.deepEqual(e.attempts,[1,2]);
  assert.equal(u.traces[e.trace].counts["Air.probe"],2);
});
