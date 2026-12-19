import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { cycles } from "../../compiler/bin/core/cycles.mjs";
import { validateCycle } from "../../compiler/bin/core/fair.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { afterPump,matchHistory } from "../../compiler/bin/core/history.mjs";
import { account } from "../../compiler/bin/core/transport.mjs";
import { correspondenceFailures,review } from "../../compiler/bin/core/review.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { target } from "../../compiler/bin/core/routes.mjs";
import { replay,budget } from "../../compiler/bin/core/replay.mjs";
import { gamma } from "./choice-cases.mjs";

async function orders() {
  const u = structural(gamma,join(import.meta.dirname,"handoff/browse.gamma"));
  prepare(u);
  certify(u);
  await bind(gamma,u);
  const expired = "BoxOffice.hold::Expired";
  const events = [null,"Reserve",expired,"TryAgain",expired,"TryAgain",expired,"TryAgain"];
  const guide = events.map(event=>({edge:u.model.steps.find(s=>s.h.event === event).id}));
  const accept = r=>r.history.length === guide.length && r.result === "committed";
  const r = await replay(u.p,u.model,target(u.model,guide),accept,{...budget,guide,cuts:true});
  assert.ok(r.observed?.reopened,r.gaps.join(", "));
  return {u,run:r.observed,guide};
}

test("stop after a complete pump and recheck the requested observation on the reopened prefix",async()=>{
  const {u,guide} = await orders();
  const count = r=>r.commands.filter(c=>c.kind === "BoxOffice.hold").length;
  const goal = target(u.model,guide);
  const limits = {...budget,guide,cuts:true,until:r=>count(r) >= 2};
  const result = await replay(u.p,u.model,goal,r=>r.reopened && count(r) === 2,limits);
  assert.ok(result.observed?.reopened,result.gaps.join(", "));
  assert.deepEqual(result.stats.prefix,{planned:8,used:5});
  const cuts = result.observed.checkpoints;
  assert.equal(cuts.length,5);
  assert.equal(cuts[3].current.state.tag,"Requesting");
  assert.equal(cuts[4].current.state.tag,"Waiting");
  assert.equal(result.observed.history[4].automatic,true);
  const rejected = await replay(u.p,u.model,goal,r=>count(r) === 3,limits);
  assert.equal(rejected.observed,undefined);
  assert.ok(rejected.gaps.includes("observation did not match"));
});

test("three distinct immediate expirations each commit once in the correct pump",async()=>{
  const {u,run} = await orders();
  const cuts = run.checkpoints;
  assert.deepEqual(account(afterPump(run),u.p.layout),
    [{operation:"BoxOffice.hold",mode:"write",issued:4,claims:4,calls:0,settlements:4}]);
  assert.deepEqual(cuts.map(c=>c.current.version),[1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(cuts.map(c=>c.pendingIds),[[],[1],[],[2],[],[3],[],[4],[]]);
  assert.deepEqual(run.history.filter(h=>h.automatic).map(h=>[h.input.atMs,h.input.event.attemptId]),
    [[16,2],[20,3]]);
  assert.equal(run.followUp.trace.length,1);
  assert.equal(run.followUp.inputs[0].event.attemptId,4);
  assert.equal(run.followUp.trace[0].atMs,24);
  assert.equal(run.state.tag,"Requesting");
  assert.equal(run.followUp.state.tag,"Waiting");
  assert.deepEqual(run.reopenedWake,{kind:"DueAt",timerName:"TryAgain",dueAtMs:28});
});

test("a history must map to a single compatible schedule including its automatic follow-up",async()=>{
  const {u,run} = await orders();
  const {table} = await finite(u);
  const g = schedule(table,{ordered:true});
  const ok = matchHistory(u,g,run);
  assert.equal(ok.status,"matched");
  assert.equal(ok.decisions,9);
  assert.equal(ok.rows.length,9);
  assert.deepEqual(correspondenceFailures({histories:[ok]}),[]);
  function reject(graph,changed,i) {
    const outcome = matchHistory(u,graph,changed);
    assert.equal(outcome.status,"mismatch");
    assert.equal(outcome.decision,i);
    const failures = correspondenceFailures({histories:[{trace:3,...outcome}]});
    assert.equal(failures[0].id,"model/run-3");
    assert.match(failures[0].reason,new RegExp("decision "+i+"$"));
    assert.equal(correspondenceFailures({cycles:[{index:4,correspondence:outcome}]})[0].id,"model/cycle-4");
  }
  for (const [i,mutate] of [
    [3,r=>r.checkpoints[2].timers[0].due++],
    [3,r=>r.checkpoints[2].current.version++],
    [4,r=>r.history[3].input.event.timerId++],
    [4,r=>r.checkpoints[3].pendingIds[0] = 1],
    [5,r=>r.history[4].input.event.attemptId = 1],
    [9,r=>r.followUp.inputs[0].event.attemptId = 2]
  ]) {
    const altered = structuredClone(run);
    mutate(altered);
    reject(g,altered,i);
  }
  const noClock = structuredClone(g);
  noClock.edges = noClock.edges.map(es=>es.filter(e=>e.action !== "Tick"));
  reject(noClock,run,4);
  const noLate = structuredClone(g);
  const issue = noLate.table.moves[ok.rows[3]-1];
  assert.ok(issue.marks.some(k=>k.startsWith("bad/issue/")));
  issue.marks = issue.marks.filter(k=>!k.startsWith("bad/issue/"));
  reject(noLate,run,4);
});

// TLC can choose any of several valid counterexamples. Exercise the
// original two cycles explicitly, including their real scheduler edges.
async function earlyLoop(file,expired) {
  const unit = structural(gamma,file);
  prepare(unit);
  certify(unit);
  await bind(gamma,unit);
  const {table} = await finite(unit);
  const g = schedule(table,{ordered:true});
  const trace = [];
  let [vertex] = g.starts;
  function go(next,event) {
    const matches = g.edges[vertex].filter(e=>{
      if (next !== e.action) return false;
      if (!event) return true;
      const m = table.moves[g.states[e.to].last[0]-1];
      return m.event === event && !m.marks.some(k=>k.startsWith("bad/"));
    });
    assert.equal(matches.length,1,next);
    trace.push({vertex,next});
    vertex = matches[0].to;
  }
  if (expired) go("Caller","Reserve");
  go("Claim");
  const loop = trace.length;
  const slot = g.operations.indexOf("BoxOffice.hold")+1;
  if (!expired) go("Handoff("+slot+")");
  go("Settle("+slot+")",expired ? "BoxOffice.hold::Expired" : "BoxOffice.hold::Occupied");
  go("Tick");
  go("Alarm","TryAgain");
  go("Claim");
  assert.equal(trace[loop].vertex,vertex);
  const p = {key:"termination",id:"termination",trace,loop};
  validateCycle(g,p,trace.map(e=>e.vertex),loop,trace.map(e=>e.next));
  const [cycle] = await cycles(unit,undefined,g,[p]);
  return cycle;
}

test("loop search keeps the original disagreement and reports the alternative history",async()=>{
  for (const [name,decision,atMs] of [["browse",4,16],["ticket",7,12]]) {
    const file = join(import.meta.dirname,"handoff",name+".gamma");
    const report = await review(gamma,file,{temporal:true,monotone:true,required:["model/termination"]});
    assert.equal(report.status,"unverified");
    const [actual] = report.subjects[0].temporal.cycles;
    assert.ok(actual.claims.includes("termination"));
    if (actual.correspondence) assert.equal(actual.correspondence.status,"matched");
    const cycle = await earlyLoop(file,name === "browse");
    assert.equal(cycle.status,"diverged");
    assert.deepEqual(cycle.divergence,{field:"bad/issue/BoxOffice.hold/before",decision,atMs});
    assert.equal(cycle.correspondence.status,"matched");
    assert.equal(cycle.correspondence.decisions,cycle.decisions+1);
    assert.ok(report.failures.some(f=>f.id === "model/termination" && f.reason === "counterexample"));
  }
});
