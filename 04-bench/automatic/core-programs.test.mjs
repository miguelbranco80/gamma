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
