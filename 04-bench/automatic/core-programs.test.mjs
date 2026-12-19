import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { review } from "../../compiler/bin/core/review.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = file=>join(import.meta.dirname,"..",file);

test("the machine alone can recover retry progress while a one-line reset keeps the cycle",async t=>{
  for (const [name,good,broken,key] of [
    ["grain/main","enter Sampling(Last)","enter Sampling(First)","termination"],
    ["exp2-payout/payout","p.attempts + 1","1","Live_settling_eventually_finishes"]
  ]) {
    const file = path(name+".gamma");
    const source = readFileSync(file,"utf8");
    assert.equal(source.split(good).length,2);
    const mutant = fixture(t,source.replace(good,broken));
    if (name.endsWith("payout")) copyFileSync(path("exp2-payout/approval.gamma"),join(mutant.dir,"approval.gamma"));
    const check = f=>review(gamma,f,{temporal:true,monotone:true,required:["model/"+key]});
    const base = await check(file);
    assert.equal(base.status,"met",JSON.stringify(base.failures));
    const model = base.subjects[0].temporal;
    const answer = m=>m.results.find(q=>q.key === key).status;
    assert.equal(answer(model.prior[0]),"counterexample");
    assert.equal(answer(model),"holds");
    assert.ok(model.comparison && model.projection.states > model.prior[0].projection.states);
    const bad = await check(mutant.file);
    assert.equal(bad.status,"unverified");
    const stuck = bad.subjects[0].temporal;
    assert.equal(answer(stuck),"counterexample");
    assert.ok(bad.failures.some(f=>f.id === "model/"+key && f.reason === "counterexample"));
    const loop = stuck.cycles.find(c=>c.claims.includes(key));
    assert.equal(loop.status,"replayed",loop.reason);
    assert.equal(loop.count,3);
  }
});

test("tasks without local endpoints use their own decision graph",async()=>{
  for (const file of ["exp2-payout/tests/fixtures/transfer","exp6-first-use/print/main","exp6-first-use/rooms/main"]) {
    const result = await review(gamma,path(file+".gamma"),{temporal:true,monotone:true});
    assert.equal(result.status,"analyzed",JSON.stringify(result.failures));
    const [u] = result.subjects;
    assert.equal(u.role,"standalone");
    assert.ok(u.temporal.results.some(q=>q.key === "termination" && q.status === "counterexample"));
    assert.equal(u.temporal.cycles[0].status,"replayed");
  }
  const pair = await review(gamma,path("exp4-payments/payout-v2.gamma"),{temporal:true});
  assert.equal(pair.status,"unverified");
  assert.match(pair.failures[0].reason,/local worker/);
});

test("remove the entire Payout contract and still discover, attain and defend the command ceiling",async t=>{
  const file = path("exp2-payout/payout.gamma");
  const before = readFileSync(file,"utf8").split("\ncontract {");
  assert.equal(before.length,2);
  const raw = before[0];
  const op = "Bank.bank_payout", key = "peak/"+op+"/5";
  async function check(source,lean) {
    const tmp = fixture(t,source);
    copyFileSync(path("exp2-payout/approval.gamma"),join(tmp.dir,"approval.gamma"));
    const out = join(tmp.dir,"results");
    const report = await review(gamma,tmp.file,{out,lean,temporal:true,monotone:true,required:[key]});
    const [u] = report.subjects;
    assert.ok(report.completed,JSON.stringify(report.failures));
    assert.deepEqual(u.declarations,[]);
    const row = u.temporal.bounds.find(b=>b.operation === op);
    const trace = u.traces[row.observed.trace];
    const run = JSON.parse(readFileSync(join(out,trace.file))).observed;
    assert.ok(run.reopened);
    const actual = run.checkpoints.at(-1).commands.filter(c=>c.kind===op);
    assert.equal(actual.length,row.observed.count);
    assert.equal(new Set(actual.map(c=>c.attemptId)).size,actual.length);
    return {row,report,u};
  }
  const {row,report,u} = await check(raw,true);
  assert.equal(report.status,"met");
  assert.equal(row.limit,5);
  assert.equal(row.observed.count,5);
  assert.equal(row.worker.calls.count,5);
  assert.equal(row.worker.settlements.count,5);
  assert.equal(u.temporal.bounds.find(b=>b.operation === "Bank.bank_lookup").worker.settlements.count,5);
  assert.ok(report.kernel.bounds.some(b=>b.operation === op && b.limit === 5));
  const prior = u.temporal.prior;
  assert.equal(prior[0].bounds.find(b=>b.operation === op).status,"cycle");
  assert.ok(prior.some(p=>p.separation.some(s=>s.claim.startsWith("count/") && s.proof && s.splits)));
  const broken = await check(raw.replace("p.attempts + 1","1"),false);
  assert.equal(broken.row.status,"cycle");
  assert.ok(broken.row.observed.count > 5);
  assert.equal(broken.report.status,"unverified");
  assert.ok(broken.report.failures.some(f=>f.id===key && f.reason.includes("Recorded ")));
});

test("search for a later settlement by default while keeping mandatory expiry possible",async t=>{
  const file = path("auto-holdout/radio/app.gamma");
  const source = readFileSync(file,"utf8");
  const check = f=>review(gamma,f,{temporal:true,monotone:true});
  const result = await check(file);
  assert.equal(result.status,"analyzed",JSON.stringify(result.failures));
  const [u] = result.subjects;
  const lookup = u.temporal.bounds.find(b=>b.operation === "Playout.lookup");
  assert.equal(lookup.worker.settlements.count,1);
  const trace = u.traces[lookup.worker.settlements.trace];
  assert.ok(trace.events.some(e=>e.startsWith("Playout.queue::")));
  assert.ok(trace.events.some(e=>e.startsWith("Playout.lookup::")));
  const changed = source.replace("safe_until: air_time","safe_until: now");
  assert.notEqual(source,changed);
  const immediate = await check(fixture(t,changed).file);
  assert.equal(immediate.status,"analyzed",JSON.stringify(immediate.failures));
  const [v] = immediate.subjects;
  const row = v.temporal.bounds.find(b=>b.operation === "Playout.queue");
  assert.equal(row.observed.count,1);
  assert.equal(row.worker.calls.count,0);
  assert.equal(row.worker.settlements.count,1);
  assert.ok(v.traces[row.worker.settlements.trace].events.includes("Playout.queue::Expired"));
});
