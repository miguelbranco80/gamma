// Keep the frozen inventory rules intact. No hand-crafted counts or
// recipient data go into the CLI. Read back the real workers' evidence.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { callerCrashes } from "../../compiler/bin/model/caller-crashes.mjs";
import { checkOriginal } from "../../compiler/bin/model/outgoing-recovery.mjs";
import { bounds,crash } from "../../compiler/bin/model/recovery-search.mjs";
import { load } from "../../compiler/bin/model/recovery.mjs";
import { variants } from "../auto-holdout/fresh/warehouse/variants.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = id=>variants.find(v=>v.id===id).source;
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-caller-crashes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("two counters agree and only the resend edit writes again after restart",t=>{
  for (const id of ["original","resend"]) {
    const dir = scratch(t);
    writeFileSync(join(dir,"app.gamma"),source(id));
    const result = invoke(dir,gamma,["review","app.gamma","--recover","--out","review"]);
    assert.equal(result.status,0,result.stdout+result.stderr);
    assert.match(result.stdout,/Count → Count → interrupted Inventory.post/);
    const {evidence:e} = JSON.parse(readFileSync(join(dir,"review/report.json")));
    const r = e.recovery, a = r.discovery.callerPaths;
    assert.equal(r.status,"sampled");
    assert.deepEqual(a.missing,["Inventory.post"]);
    assert.deepEqual(a.added.map(s=>s.cut),["before-write","after-write"]);
    assert.ok(r.crashes<=bounds.crashes);
    const [before,after] = a.added.map(s=>r.cases[s.caseIndex]);
    assert.equal(after.fromCaller,a.starts[0].id);
    const [rollback,commit] = a.commits.map(t=>r.cases[t.caseIndex]);
    assert.deepEqual(a.commits.map(t=>t.cut),["before-input-commit","input-committed"]);
    assert.equal(rollback.fromCaller,after.fromCaller);
    assert.equal(commit.fromCaller,after.fromCaller);
    assert.equal(rollback.saved.work.length,0);
    assert.equal(commit.saved.work.length,1);
    assert.equal(rollback.recovery.redelivered,commit.machineDigest);
    // The ordinary duplicate has the same state, event and event ID but
    // it did not enqueue a post. Its digest must never satisfy this test.
    const ordinary = r.cases.find(c=>!c.fromCaller && c.cut===commit.cut &&
      c.kind===commit.kind && c.state===commit.state);
    assert.notEqual(ordinary.machineDigest,commit.machineDigest);
    for (const c of [rollback,commit]) {
      const events = new Set(c.recovery.outcomes.flatMap(o=>o.trace.map(t=>t.event)));
      for (const tag of ["Accepted","Rejected","TimedOut"]) assert.ok(events.has("Inventory.post::"+tag));
      assert.deepEqual(c.recovery.checks[0].event,after.prefix.filter(t=>t.input).at(-1).input);
    }
    assert.deepEqual(before.interrupted,after.interrupted);
    const counts = after.prefix.filter(t=>t.input).map(t=>t.input);
    assert.deepEqual(counts.map(c=>c.kind),["Count","Count"]);
    assert.notEqual(counts[0].eventId,counts[1].eventId);
    const [one,two] = counts.map(c=>c.payload);
    assert.equal(one.bin,after.args.bin);
    assert.equal(two.bin,after.args.bin);
    assert.notEqual(one.badge,two.badge);
    assert.equal(one.units,two.units);
    const payload = {...after.args,units:one.units};
    assert.deepEqual(after.interrupted.payload,payload);
    assert.deepEqual(before.saved.writes,[]);
    assert.deepEqual(after.saved.writes,[{kind:"Inventory.post",payload,ordinary:1,idempotent:1}]);
    assert.equal(r.bodies.status,"sampled");
    assert.equal(e.recoveryEquations.status,"sampled");
    for (const c of [before,after]) {
      checkOriginal(r,c);
      const [lost] = c.recovery.outcomes[0].trace;
      assert.equal(lost.event,"Inventory.post::UncertainCrash");
      assert.equal(lost.replyTo.attemptId,c.interrupted.attemptId);
    }
    assert.throws(()=>checkOriginal(r,{...after,args:r.arguments[0]}),/original recovery input/);
    assert.throws(()=>checkOriginal(r,{...after,fromCaller:"other"}),/original recovery input/);
    if (id==="original") {
      assert.deepEqual(r.programRepeats,[]);
      assert.equal(after.recovery.outcomes[0].state.tag,"Review");
    } else {
      assert.equal(r.programRepeats.length,1);
      const [twice] = r.programRepeats;
      assert.equal(r.cases[twice.caseIndex],after);
      const o = after.recovery.outcomes[twice.outcomeIndex];
      assert.equal(o.trace[twice.stepIndex].attemptId,after.interrupted.attemptId+1);
      assert.deepEqual(o.writes,[{kind:"Inventory.post",payload,ordinary:2,idempotent:1}]);
      assert.ok(e.afterLoss.samples.observations>0);
    }
  }
});

async function discover(t,code,limit={},existing=[]) {
  const file = join(scratch(t),"app.gamma");
  writeFileSync(file,code);
  const p = await load(gamma,file), cases = [...existing], gaps = new Set();
  const audit = await callerCrashes(gamma,file,p,cases,{...bounds,...limit},gaps);
  return {cases,gaps,audit,interrupt:c=>crash(gamma,file,p,scratch(t),c)};
}

const inventory = source("original");
const rare = inventory.replace("e.units != first.units","e.units != first.units || first.units != 73125");
test("large counts survive the small example preference and the child checks the entire prefix",async t=>{
  const {cases:[c,after],interrupt} = await discover(t,rare);
  assert.equal(c.claim.payload.units,73125);
  assert.equal(c.cut,"before-write");
  assert.equal(interrupt(after).saved.writes[0].payload.units,73125);
  assert.throws(()=>interrupt({...c,claim:{...c.claim,attemptId:77}}),/changed the interrupted claim/);
  assert.throws(()=>interrupt({...c,checkpoint:"wrong"}),/changed the saved rows/);
  const other = structuredClone(c);
  other.path[0].event.payload.badge = "distinct";
  assert.throws(()=>interrupt(other),/changed the saved rows/);
});

test("a single read can use the last slot but a write requires both interruptions",async t=>{
  const {cases,gaps} = await discover(t,inventory,{crashes:1});
  assert.deepEqual(cases,[]);
  assert.ok(gaps.has("Additional crash points beyond the limit"));
  const spare = await discover(t,inventory,{crashes:3});
  assert.deepEqual(spare.cases.map(c=>c.cut),["before-write","after-write"]);
  assert.ok(spare.audit.gaps.includes("No room for both caller checkpoints"));
  assert.deepEqual((await discover(t,inventory,{depth:2})).cases,[]);
  const seen = [{cut:"before-write",kind:"Inventory.post"}];
  assert.deepEqual((await discover(t,inventory,{},seen)).cases,seen);
  const read = rare.replace("send post(","send readonly post(")
    .replaceAll(" | UncertainCrash","").replace("::{TimedOut}","::TimedOut");
  const one = await discover(t,read,{crashes:1});
  assert.equal(one.cases.length,1);
  assert.equal(one.cases[0].cut,"read-in-flight");
  assert.equal(one.interrupt(one.cases[0]).claim.readonly,true);
});

test("a proposed write must survive its guard without a due timer or a sibling",async t=>{
  const denied = rare+"\ncontract { enforce small on Inventory.post(s,b,u) => u < 73125 }\n";
  const a = await discover(t,denied);
  assert.ok(a.audit.skipped>0);
  assert.deepEqual(a.cases,[]);
  const late = rare.replace("now >= first.deadline","now < first.deadline");
  const b = await discover(t,late);
  assert.ok(b.audit.skipped>0);
  assert.deepEqual(b.cases,[]);
  const send = "send Inventory.post(sheet, bin, first.units, timeout: 2s)";
  const two = await discover(t,rare.replace(send,send+"\n        "+send));
  assert.ok(two.audit.skipped>0);
  assert.deepEqual(two.cases,[]);
});
