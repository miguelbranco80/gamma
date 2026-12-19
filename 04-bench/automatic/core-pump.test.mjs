import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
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
  return {u,run:r.observed};
}

test("three distinct immediate expirations each commit once in the correct pump",async()=>{
  const {run} = await orders();
  const cuts = run.checkpoints;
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
