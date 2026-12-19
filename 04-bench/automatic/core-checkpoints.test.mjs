import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { bind,demonstrate } from "../../compiler/bin/core/evidence.mjs";
import { checkpoints } from "../../compiler/bin/core/checkpoints.mjs";
import { standaloneRestarts } from "../../compiler/bin/core/restart-standalone.mjs";
import { saved } from "../../compiler/bin/core/saved.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = name=>join(import.meta.dirname,"..",name+".gamma");
async function samples(file) {
  const u = structural(gamma,file);
  prepare(u);
  certify(u);
  await bind(gamma,u);
  u.histories = [];
  await demonstrate(u);
  return u;
}

test("a captured group can have two claims, one answer or an unanswered bank write",async t=>{
  const {dir} = fixture(t,"");
  const u = await samples(app("exp2-payout/payout"));
  const {run} = u.histories.find(({run})=>run.history.some(h=>h.state === "RetryWait"));
  const cuts = await checkpoints(dir,u.p,run);
  for (const cut of cuts) assert.deepEqual(saved(cut.file),cut.image);
  const status = cut=>cut.image.commands.map(c=>c.status);
  assert.deepEqual(status(cuts[0]),["Pending","Pending"]);
  assert.deepEqual(status(cuts[1]),["Dispatched","Dispatched"]);
  assert.deepEqual(status(cuts[2]).sort(),["Dispatched","Settled"]);
  assert.equal(cuts[1].action.after,1);
  assert.deepEqual(cuts[1].action.claimed.map(c=>c.claimGen),[1,1]);
  assert.equal(cuts[0].image.timers[0].due_at_ms,30000);
  assert.deepEqual(cuts[2].image.timers,cuts[0].image.timers);
  const bank = cuts.find(c=>c.action.claimed?.some(k=>k.kind === "Bank.bank_payout"));
  assert.equal(bank.image.owners[0].state.tag,"Paying");
  assert.equal(bank.image.commands.at(-1).status,"Dispatched");
  assert.equal(bank.image.commands.at(-1).claim_gen,1);
  const retry = cuts.find(c=>c.image.owners[0].state.tag === "RetryWait");
  assert.equal(retry.image.timers.filter(t=>t.status === "Active").length,1);
});

test("a store snapshot, adapter generation and actual reply must all be reproducible",async t=>{
  const {dir} = fixture(t,"");
  const u = await samples(app("automatic/scales"));
  const {run} = u.histories.find(({run})=>run.history.some(h=>h.state === "Moving"));
  const cut = async (name,edit)=>{
    const path = join(dir,name);
    mkdirSync(path);
    const changed = structuredClone(run);
    edit(changed);
    return checkpoints(path,u.p,changed);
  };
  await cut("control",()=>{});
  await assert.rejects(cut("snapshot",r=>r.checkpoints[1].pendingIds=[]),/Different old checkpoint/);
  await assert.rejects(cut("adapter",r=>r.transport.calls[0].claimGen++),/Different original/);
  await assert.rejects(cut("payload",r=>r.history[1].input.event.payload=0),/Different old checkpoint/);
});

test("a failed earlier control blocks the candidate even when later cuts reproduce",async t=>{
  const {dir} = fixture(t,"");
  const u = await samples(app("automatic/scales"));
  const {run} = u.histories.find(({run})=>run.history.some(h=>h.state === "Moving"));
  const cuts = await checkpoints(dir,u.p,run);
  const claim = cuts.find(c=>c.action.phase === "committed" && c.action.claims.length);
  claim.action.claims[0].claimGen++;
  const {rows} = await standaloneRestarts(dir,cuts,u.p,u.p);
  const first = rows.find(r=>r.cut === 1 && r.mode === "continue");
  assert.equal(first.status,"open");
  assert.match(first.error.reason,/earlier effects.*claimGen/);
  assert.equal(first.candidate,undefined);
  assert.ok(rows.some(r=>r.cut>1 && r.status === "matched"));
});
