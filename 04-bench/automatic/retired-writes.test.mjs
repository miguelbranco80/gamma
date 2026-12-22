import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { retiredWrites } from "../../compiler/bin/model/retired-writes.mjs";
import { spawnSync } from "node:child_process";
import { stripped } from "./bare.mjs";
import { fixture,gamma } from "./recovery-fixture.mjs";

const image = stripped("04-bench/automatic/observatory.gamma");
const line = "send Camera.expose(b.serial, hue, timeout: 2s)";
const two = image.replace(line,line+"\n      send Camera.expose(fallback, hue, timeout: 2s)");

// Independent of the sampler. Deliver the first command to a separate
// table, then stop either side of the second insert. Both workers see
// exactly the same two dispatched rows. A real lookup checks that table.
async function runCamera(t,second) {
  const {dir} = fixture(t,two);
  const {bindings:{observatoryMachine:m}} = await compile(gamma,join(dir,"app.gamma"));
  const camera = new DatabaseSync(join(dir,"camera.sqlite"));
  const inspect = [];
  camera.exec("CREATE TABLE shots (plate TEXT)");
  let now = 1;
  const read = () => camera.prepare("SELECT plate FROM shots ORDER BY rowid").all().map(row=>row.plate);
  const boot = bootId => new SqliteGammaStore({dbPath:join(dir,"worker.sqlite"),bootId,nowMs:()=>now});
  const before = boot("before");
  try {
    before.createInstance(m,"one",{hue:"red",fallback:"Y"});
    before.dispatchEvent(m,"one",{kind:"Begin",eventId:"launch",payload:{serial:"X"}});
    const calls = before.claimPendingOutbox("one",now,m.protocol.command);
    assert.deepEqual(calls.map(x=>[x.kind,x.attemptId,x.payload.plate]),[
      ["Camera.expose",1,"X"],["Camera.expose",2,"Y"]]);
    for (const call of calls.slice(0,second?2:1))
      camera.prepare("INSERT INTO shots VALUES (?)").run(call.payload.plate);
  } finally { before.close(); }
  const after = boot("after");
  try {
    const runner = createRunner(m,after,{async execSend(c) {
      if (c.kind==="Mount.align") return {tag:"Ready"};
      assert.equal(c.kind,"Camera.inspect");
      inspect.push(c.payload.ticket);
      return {tag:read().includes(c.payload.ticket) ? "Present" : "Empty"};
    }});
    await runner.pumpUntilQuiescent("one");
    now+=3000;
    await runner.pumpUntilQuiescent("one");
    const rows = after.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
    return {state:runner.getState("one").state.tag,inspect,records:read(),rows:rows.map(x=>x.status)};
  } finally { after.close();camera.close(); }
}

test("two identical worker histories can mean one or two accepted exposures",async t=>{
  const a = await runCamera(t,false), b = await runCamera(t,true);
  assert.deepEqual(a,{state:"Finished",inspect:["X"],records:["X"],rows:["Settled","Cancelled","Settled","Settled"]});
  assert.deepEqual(b,{...a,records:["X","Y"]});
});

test("stop on both sides of the second same-route write and check the exact claim",t=>{
  const {dir} = fixture(t,two);
  const r = spawnSync(gamma,["review","app.gamma","--recover","--out","inspection"],
    {cwd:dir,encoding:"utf8",timeout:90000});
  assert.ifError(r.error);
  assert.equal(r.status,0,r.stdout); // Review inspects the program. The separate bounded model rejects this shape.
  assert.match(r.stdout,/simulated recipient recorded Camera.expose #2/);
  assert.match(r.stdout,/handled Camera.expose::UncertainCrash for #1/);
  assert.match(r.stdout,/one fewer ordinary recipient record/);
  const p = JSON.parse(readFileSync(join(dir,"inspection/report.json")));
  const control=spawnSync(gamma,["verify","app.gamma","--automatic","--json"],{cwd:dir,encoding:"utf8"});
  assert.notEqual(control.status,0);
  assert.ok(JSON.parse(control.stdout).diagnostics.some(d=>d.code==="E0804"));
  const {cases,retiredWrites:found} = p.evidence.recovery;
  assert.equal(found.length,1);
  const [example] = found;
  const {caseIndex:i,beforeCase:j,outcomeIndex:k} = example;
  assert.deepEqual([cases[j].cut,cases[i].cut],["before-write","after-write"]);
  assert.deepEqual(cases[j].interrupted,cases[i].interrupted);
  assert.equal(cases[j].machineDigest,cases[i].machineDigest);
  assert.deepEqual([cases[j].saved.writes.length,cases[i].saved.writes.length],[1,2]);
  assert.equal(cases[i].interrupted.attemptId,2);
  assert.equal(cases[i].recovery.outcomes[k].interruptedRow.status,"Cancelled");
  assert.ok(cases[i].recovery.outcomes.some(o=>o.state.tag==="Finished"));
  for (const change of [
    o=>o.interruptedRow.claimGen++,
    o=>o.interruptedRow.attemptId--,
    o=>o.interruptedRow.payload.plate="altered",
    o=>o.interruptedRow.instanceId="another",
    o=>o.trace[0].replyTo.attemptId=2,
  ]) {
    const bad = structuredClone(cases);
    change(bad[i].recovery.outcomes[k]);
    assert.throws(()=>retiredWrites(bad),/interrupted write|Cancelled write/);
  }
});

test("settled attempts and reads do not count as locally cancelled writes",t=>{
  const keep = two.replace("send Mount.align(timeout: 1s)\n      enter Aligning(t)","stay Exposing(t)");
  const r = fixture(t,keep).run();
  assert.deepEqual(r.retiredWrites,[]);
  const c = r.cases.find(c=>c.cut==="after-write" && c.interrupted.attemptId===2);
  assert.ok(c.recovery.outcomes.every(o=>o.interruptedRow.status==="Settled"));
  const single = fixture(t,image).run();
  assert.deepEqual(single.retiredWrites,[]);
  assert.ok(single.cases.some(x=>x.cut==="read-in-flight"));
});

test("an ordinary recipient can see the second call even when the deduplicating one stores it once",t=>{
  const r = fixture(t,two.replace("expose(fallback, hue","expose(b.serial, hue")).run();
  assert.equal(r.retiredWrites.length,1);
  const [x] = r.retiredWrites;
  assert.equal(x.ordinary,2);
  const {saved} = r.cases[x.caseIndex];
  assert.deepEqual(saved.writes.map(w=>[w.ordinary,w.idempotent]),[[2,1]]);
});

test("the durable cancellation must identify the interrupted dispatch generation",t=>{
  const {mutate,run} = fixture(t,two);
  mutate("compiler/bin/model/recovery.mjs","interruptedRow: () => interruptedRow(db,restart)",
    "interruptedRow: () => { const v=interruptedRow(db,restart); if(v?.status==='Cancelled') v.claimGen++; return v; }");
  run(/Different interrupted write on restart/);
});
