// The default arguments and reply values never both offer a load and
// scan the right units. Exercise recovery from the actual dispatches.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { recoveryEquations } from "../../compiler/bin/model/outgoing-recovery.mjs";
import { crash, bounds } from "../../compiler/bin/model/recovery-search.mjs";
import { load } from "../../compiler/bin/model/recovery.mjs";
import { extraCrashes } from "../../compiler/bin/model/reply-crashes.mjs";
import { candidates } from "../auto-holdout/supply/produce.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-reply-crashes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("the worker reaches both commits, loses the answer, then reclaims the lookup", t=>{
  const dir = scratch(t);
  writeFileSync(join(dir,"app.gamma"),candidates[0].source);
  const result = invoke(dir,gamma,["review","app.gamma","--recover","--out","review"]);
  assert.equal(result.status,0,result.stdout);
  assert.match(result.stdout,/Interrupted Pool.move, Pool.receipt/);
  const {evidence:e} = JSON.parse(readFileSync(join(dir,"review/report.json")));
  const r = e.recovery;
  assert.equal(r.status,"sampled");
  const {missing,matched,added} = r.discovery.replyPaths;
  assert.deepEqual(new Set(missing),new Set(["Pool.move","Pool.receipt"]));
  assert.ok(matched>=1);
  assert.equal(r.crashes,r.discovery.sites+added.length);
  assert.ok(r.crashes<=bounds.crashes);
  const extra = r.cases.filter(c=>c.fromReply!==undefined);
  const at = (cut,kind)=>extra.find(c=>c.cut===cut && c.kind===kind);
  const before = at("before-write","Pool.move"), after = at("after-write","Pool.move");
  const {load:m} = before.interrupted.payload;
  const scan = before.prefix.find(x=>x.input?.kind==="Scan").input;
  assert.deepEqual(scan.payload,{destination:m.destination,units:m.units});
  assert.equal(m.units%6,0);
  assert.ok(m.units>=before.args.order.minimum && m.units<=before.args.order.maximum);
  assert.equal(before.saved.writes.length,0);
  assert.deepEqual(after.interrupted,before.interrupted);
  assert.deepEqual(after.saved.writes,[{kind:"Pool.move",payload:{load:m},ordinary:1,idempotent:1}]);
  for (const c of [before,after]) {
    assert.equal(c.saved.state.tag,"Booking");
    const o = c.recovery.outcomes[0];
    assert.equal(o.trace[0].event,"Pool.move::UncertainCrash");
    assert.equal(o.trace[1].send,"Pool.receipt");
    assert.deepEqual(o.trace[1].payload,{transfer:m.transfer});
    assert.equal(o.trace[0].replyTo.attemptId,c.interrupted.attemptId);
  }
  const during = at("read-in-flight","Pool.receipt");
  assert.equal(during.saved.state.tag,"Checking");
  assert.equal(during.recovery.checks[0].activeGeneration,2);
  assert.equal(during.recovery.outcomes[0].trace[0].claimGen,2);
  assert.equal(at("before-input-commit","Scan").recovery.redelivered,at("input-committed","Scan").machineDigest);
  assert.equal(e.recoveryEquations.status,"sampled");
  assert.deepEqual(e.recoveryEquations.notObserved,[]);
  before.args = r.arguments[0];
  const wrong = recoveryEquations(e.currentInduction,r);
  assert.equal(wrong.status,"unverified");
  assert.match(wrong.error,/original recovery input/);
});

test("extra cases respect the first budget and must reach the same claim and checkpoint", async t=>{
  const file = join(scratch(t),"app.gamma");
  writeFileSync(file,candidates[0].source);
  const p = await load(gamma,file);
  const cases = ["Pool.stock","Pool.space"].map(kind=>({cut:"read-in-flight",kind}));
  const gaps = new Set();
  const extra = await extraCrashes(gamma,file,p,cases,{...bounds,crashes:3},gaps);
  assert.equal(cases.length,3);
  assert.equal(extra.added.length,1);
  assert.ok(gaps.has("Additional crash points beyond the limit"));
  const target = cases.at(-1);
  const attempt = c=>crash(gamma,file,p,scratch(t),c);
  assert.throws(()=>attempt({...target,claim:{...target.claim,attemptId:77}}),/changed the interrupted claim/);
  assert.throws(()=>attempt({...target,checkpoint:"stale"}),/changed the saved rows/);
  const wrong = structuredClone(target);
  wrong.path[0].confirmed.attemptId++;
  assert.throws(()=>attempt(wrong),/different handoff|did not commit one ordinary handoff/);
  const bad = structuredClone(target);
  bad.path[0].replies[0].value.crates = "invalid";
  assert.throws(()=>attempt(bad),/crates|did not commit one ordinary handoff/);
});
