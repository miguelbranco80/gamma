import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { compareCuts } from "../../compiler/bin/core/cycles.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { finite,rowFilter } from "../../compiler/bin/core/finite.mjs";
import { budget,replay } from "../../compiler/bin/core/replay.mjs";
import { decisions,target,agrees } from "../../compiler/bin/core/routes.mjs";
import { schedule,describeState } from "../../compiler/bin/core/schedule.mjs";
import { checkModel,temporal } from "../../compiler/bin/core/temporal.mjs";
import { render } from "../../compiler/bin/core/tla.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = file=>join(import.meta.dirname,"..",file);
async function program(file) {
  const u = structural(gamma,file);
  prepare(u);
  certify(u);
  await bind(gamma,u);
  return u;
}

test("either reply order retires the correct original request without erasing its sibling",async()=>{
  const u = await program(path("auto-holdout/checklist.gamma"));
  const {table} = await finite(u);
  const g = schedule(table);
  for (const [a,b] of [[1,2],[2,1]]) {
    const path = [{action:"Init",to:[...g.starts][0]}];
    function advance(action,state) {
      const from = path.at(-1).to;
      const choice = g.edges[from].find(e=>e.action === action &&
        (!state || describeState(g,e.to).state === state));
      assert.ok(choice,action);
      path.push({from,...choice});
      return describeState(g,choice.to);
    }
    advance("Claim");
    advance("Handoff(1)");
    advance("Handoff(2)");
    const first = advance(`Settle(${a})`,"Checking");
    assert.deepEqual(first.calls,{[`Catalog.exists[${b}]`]:"handed"});
    const last = advance(`Settle(${b})`,"Cleared");
    assert.deepEqual(last.calls,{});
    const guide = decisions(g,path);
    const r = await replay(u.p,u.model,target(u.model,guide),r=>agrees(guide,r),
      {...budget,guide,filter:rowFilter(u,table),cuts:true});
    assert.ok(r.observed?.reopened,r.gaps.join(", "));
    compareCuts(u,g,guide,r.observed);
    const events = r.observed.history.slice(1).map(h=>h.input.event);
    assert.deepEqual(events.map(e=>e.attemptId),[a,b]);
    events[1].attemptId = a;
    assert.equal(agrees(guide,r.observed),false);
  }
  const source = render(table);
  // A bad retirement that keeps every old slot changes either the
  // alignment invariant or the graph, even with identical handler tags.
  const bad = source.replace("At(Idle) \\cup {retired}","At(Idle)");
  assert.notEqual(bad,source);
  assert.throws(()=>checkModel(g,bad),/Incomplete temporal run|TLC action|Different reachable/);
});

test("refine a terminal stutter only when reaching the stuck state is impossible",async t=>{
  const pathName = path("auto-holdout/checklist.gamma");
  const u = await program(pathName);
  const model = await temporal(u);
  assert.equal(model.capacities["Catalog.exists"],2);
  assert.equal(model.prior[0].results[0].status,"counterexample");
  assert.equal(model.comparison.firstExcluded,3);
  assert.equal(model.results[0].status,"holds");
  const code = readFileSync(pathName,"utf8").replace("stay Checking(true)","stay Checking(false)");
  const changed = await temporal(await program(fixture(t,code).file));
  assert.equal(changed.results[0].status,"counterexample");
  assert.equal(changed.prior.length,0);
  const [prefix] = changed.cycles;
  assert.equal(prefix.status,"prefix");
  assert.equal(prefix.count,0);
  assert.equal(prefix.blocked,true);
  assert.equal(prefix.decisions,3);
  assert.equal(prefix.state,"Checking");
});

test("three writes of one kind can survive, be replaced and remain in a fair loop",async()=>{
  const u = await program(path("automatic/crates.gamma"));
  const model = await temporal(u);
  assert.equal(model.capacities["Dock.load"],3);
  assert.equal(model.results[0].status,"counterexample");
  const [c] = model.cycles;
  assert.equal(c.status,"replayed",c.reason);
  assert.equal(c.count,3);
  assert.ok(c.decisions >= 4);
});
