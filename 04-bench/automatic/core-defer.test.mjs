import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { response } from "../../compiler/bin/core/fair.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { checkModel } from "../../compiler/bin/core/temporal.mjs";
import { properties,render } from "../../compiler/bin/core/tla.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name+".gamma");
const editing = path("exp10-cue-meter/original"), payout = path("exp2-payout/payout");
const options = {ordered:true,fifo:2};

async function load(file,settings) {
  const u = structural(gamma,file,settings);
  prepare(u);
  certify(u);
  await bind(gamma,u);
  const {table} = await finite(u);
  return {u,g:schedule(table,options),table};
}

function take(g,from,action,event) {
  const row = g.edges[from].find(e=>e.action === action && (!event ||
    g.table.moves[g.states[e.to].last[0]-1]?.event === event));
  assert.ok(row,"Missing "+action+" "+(event ?? ""));
  return row.to;
}

test("restart keeps order and repeats, with no host interleaving during closure",async()=>{
  const {g,table} = await load(editing);
  assert.deepEqual(g.kinds,["Seek","Jog"]);
  const [init] = g.starts;
  let at = take(g,init,"Defer(1)");
  at = take(g,at,"Crash");
  at = take(g,at,"Reopen");
  const same = take(g,at,"Defer(1)");
  assert.deepEqual(g.states[same].inbox,[1,1]);
  at = take(g,at,"Defer(2)");
  assert.deepEqual(g.states[at].inbox,[1,2]);
  assert.ok(!g.edges[at].some(e=>e.action.startsWith("Defer")));
  for (const action of ["Claim","Handoff(1)","Settle(1)"])
    at = take(g,at,action,action.startsWith("Settle") ? "Audio.length::Known" : undefined);
  for (const event of ["Seek","Jog"]) {
    assert.equal(g.states[at].provisional,true);
    assert.ok(g.edges[at].every(e=>["Next","Replay"].includes(e.action)));
    at = take(g,at,"Replay",event);
  }
  assert.deepEqual(g.states[at].inbox,[]);
  assert.ok(!g.states[at].provisional && g.edges[at].some(e=>e.action === "Tick"));
  const source = render(table,options);
  assert.equal(checkModel(g,source).results.length,1);
  assert.throws(()=>checkModel(g,source.replace("i <= j","i >= j")),/Unexpected TLC action|different state/);
  assert.throws(()=>checkModel(g,source.replace("Capacity == 2","Capacity == 1")),/Different reachable/);
});

const rule = `contract {
  liveness before_approval: always (pending(Checks.run_budget) ~>
    (!pending(Checks.run_budget) && !pending(Checks.run_compliance) && !seen(Approve)))
}`;

test("a point before handling approval can disappear between Payout commits",async t=>{
  const {dir} = fixture(t,"");
  const policy = join(dir,"observe.policy");
  writeFileSync(policy,rule);
  const {g,table} = await load(payout,{policy});
  const claimed = properties(table,2).filter(q=>q.id === "policy/before_approval");
  assert.equal(claimed.length,2);
  assert.deepEqual(claimed.map(q=>response(g,q).counterexample),[false,true]);
  const plain = schedule(table,{ordered:true});
  assert.deepEqual(claimed.map(q=>response(plain,q).counterexample),[false,false]);
  const hidden = g.states.filter(s=>s.provisional && g.cells[s.pc].tag === "WaitingApproval");
  const before = s=>g.cells[s.pc].responses.includes("policy/before_approval");
  assert.ok(hidden.some(s=>s.inbox.length === 2 && before(s)));
  // A first invalid approval can stay in the same tag but has been handled.
  assert.ok(hidden.some(s=>s.inbox.length === 1 && !before(s)));
  assert.ok(hidden.filter(s=>s.inbox.length === 2).every(before));
});
