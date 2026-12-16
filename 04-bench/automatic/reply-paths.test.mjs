// Both implementations type-check. One graph loses a successful decision.
// The answer example is found independently and the comparison replays it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { candidates } from "../auto-holdout/supply/produce.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function review(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-crates-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"app.gamma"),source);
  const result = invoke(dir,gamma,["review","app.gamma","--out","review"]);
  assert.equal(result.status,0,result.stdout);
  const report = JSON.parse(readFileSync(join(dir,"review/report.json")));
  assert.equal(report.status,"analyzed");
  return {dir,text:result.stdout,...report.evidence};
}

test("replay the actual scan and compare it to each edge all the way to Done", async t=>{
  const {source} = candidates[0];
  const r = review(t,source);
  const {currentExecutions:x,currentAnswers:a,receiptPaths:p,dir} = r;
  const extra = x.explored.replyPaths;
  assert.deepEqual(x.terminalCoverage.reached,["Done","Investigate","Stopped"]);
  assert.deepEqual(extra.additionalEndings,["Done","Investigate"]);
  assert.equal(extra.completed,extra.available);
  assert.match(r.text,/reply examples in the model also reached Done, Investigate/);
  assert.equal(p.status,"sampled");
  assert.deepEqual(p.samples[0].matching.map(x=>[x.write,x.read]),[["load.transfer","transfer"]]);
  const altered = source.replace("enter Done(proof)",'enter Stopped("expired")');
  assert.notEqual(altered,source);
  writeFileSync(join(dir,"other.gamma"),altered);
  assert.equal(invoke(dir,gamma,["verify","other.gamma","--automatic","--out","other"]).status,0);
  const check = answers=>crosscheck(gamma,join(dir,"app.gamma"),join(dir,"other"),undefined,
    undefined,undefined,undefined,answers);
  const early = await check();
  assert.equal(early.status,"sampled");
  assert.deepEqual(early.terminalCoverage.reached,["Stopped"]);
  const bad = await check(a);
  assert.equal(bad.status,"disagreement",bad.error);
  const d = bad.disagreement;
  assert.equal(d.replayed,true);
  assert.deepEqual(d.trace.map(x=>x.event?.kind),[undefined,"Pool.stock::Counted","Pool.space::Measured","Scan","Pool.move::Moved"]);
  const [start,stock,space,scan,last] = d.trace;
  assert.equal(stock.event.payload.depot,start.init.order.origin);
  assert.equal(space.event.payload.depot,start.init.order.destination);
  assert.equal(scan.event.payload.units,last.event.payload.move.units);
  assert.equal(scan.event.payload.destination,start.init.order.destination);
  assert.ok(last.event.payload.reference);
  const stale = await check({...a,digest:"stale"});
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/another build/);
  const cold = await check({...a,traces:[{recovery:{caseIndex:0}}]});
  assert.equal(cold.explored.replyPaths.available,0);
});

test("the same reachable handoff can feed cancellation, crash and receipt comparisons",t=>{
  const altered = witness=>review(t,candidates.find(c=>c.witness===witness).source);
  const cancel = altered("late cancellation").writeOutcomes;
  assert.equal(cancel.status,"sampled");
  const [row] = cancel.callers;
  assert.equal(row.recorded.inputs.at(-1).event.kind,"Cancel");
  assert.equal(row.ending.views.v1.detail,"cancelled");
  assert.equal(row.recorded.records.length,1);
  assert.equal(row.noRecord.records.length,0);
  const crash = altered("abandoned claim").writeOutcomes.answers[0];
  assert.equal(crash.recorded.inputs[0].event.kind,"Pool.move::UncertainCrash");
  assert.equal(crash.ending.views.v1.detail,"stock changed");
  assert.equal(crash.noRecord.inputs[0].event.kind,"Pool.move::Stale");
  const [s] = altered("misfiled receipt").receiptPaths.samples;
  assert.ok(s.difference);
  assert.equal(s.direct.ending.views.v1.phase,"review");
  assert.equal(s.recovered.ending.views.v1.phase,"moved");
  assert.deepEqual(s.direct.history.inputs[0].event.payload,s.recovered.history.inputs[1].event.payload);
});
