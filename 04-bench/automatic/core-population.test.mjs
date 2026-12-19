import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { finite,cell } from "../../compiler/bin/core/finite.mjs";
import { verifyInvariants } from "../../compiler/bin/core/proof.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { response } from "../../compiler/bin/core/fair.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

function check(file) {
  const u = structural(gamma,file);
  prepare(u);
  certify(u);
  return u;
}
const path = file=>join(import.meta.dirname,"..",file);

test("a replacement cannot overlap the request which caused it",async()=>{
  for (const [file,state,a,b] of [
    ["exp7-pi/driver/parallel","Waiting","Api.fast","Api.next"],
    ["exp1-scheduler/scheduler","Running","ChildRuntime.run_child","ChildRuntime.probe_child"]
  ]) {
    const u = check(path(file+".gamma"));
    const {model} = u;
    assert.ok(model.states.get(state).facts.some(f=>f.a === "?live request configurations"));
    const {table} = await finite(u);
    const groups = table.states.map((_,i)=>cell(table,i+1)).filter(c=>c.tag === state);
    assert.ok(groups.some(c=>c.calls.includes(a)));
    assert.ok(groups.some(c=>c.calls.includes(b)));
    for (const c of groups) assert.notEqual(c.calls.includes(a),c.calls.includes(b));
    if (state === "Waiting")
      assert.equal(response(schedule(table),{id:"termination"}).counterexample,false);
    const altered = structuredClone(model.states);
    altered.get(state).facts.push({a:"@pending/"+a,op:"==",b:0});
    assert.throws(()=>verifyInvariants(model.graph,u.observer,altered),/Uncertified induction/);
  }
});

test("unbounded arrivals do not get a truncated finite request population",async t=>{
  const {file} = fixture(t,`module Backlog
version 1
external Shop { send readonly read(timeout: Duration) -> Ok | TimedOut }
event { Ask }
states v1 { Ready terminal Done }
machine Backlog() uses Shop {
  init() => enter Ready
  state Ready {
    on Ask => { send Shop.read(timeout: 1s) stay Ready }
    on Shop.read::{Ok | TimedOut} => enter Done
  }
}`);
  const u = check(file);
  assert.equal(u.model.graph.world.capacities,undefined);
  await assert.rejects(finite(u),/concurrent operation/);
});
