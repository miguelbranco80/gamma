import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { batchAttempts } from "../../compiler/bin/model/batch-attempts.mjs";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { replayBatchIdle } from "../../compiler/bin/model/batch-idle.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const stopped = returns.replace("send Desk.return_item(s.a.code, timeout: 3s)","");
const reverse = stopped.replace("y.code, timeout: 3s","y.code, timeout: 1s")
  .replace("on Desk.return_item::{TimedOut | UncertainCrash}",
    "on Desk.return_item::UncertainCrash => { send Desk.return_item(s.a.code, timeout: 3s) stay First(s) }\n    on Desk.return_item::TimedOut");
const reboot = returns.replace("on Desk.return_item::{TimedOut | UncertainCrash}",
  "ignore Desk.return_item::UncertainCrash\n    on Desk.return_item::TimedOut");

function fixture(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-batch-stop-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,source);
  return {dir,file};
}

function confirm(t,source) {
  const {dir,file}=fixture(t,source);
  const out=join(dir,"evidence");
  const run=spawnSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  assert.ifError(run.error);
  assert.equal(run.status,1,run.stdout+run.stderr);
  const {status,evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(status,"failed");
  assert.equal(e.current.status,"counterexample");
  assert.ok(e.current.diagnostics.some(d=>d.code==="E0807"));
  // A different reachable order is evidence of a real stop, but it
  // must never count as a replay of this particular TLC path.
  if (source===reverse) {
    assert.equal(e.deadlock.status,"unreplayed");
    assert.match(e.deadlock.reason,/different ordered path/);
  } else assert.equal(e.deadlock.status,"replayed");
  const x=e.writeBatches.attempts.execution;
  assert.equal(x.status,"replayed",x.reason);
  assert.equal(x.digest,e.writeBatches.digest);
  assert.deepEqual(x.final,{state:"First",terminal:false,wake:"Blocked",pending:0,timers:0,deferred:[],
    callers:{handled:[],deferred:[],ignored:[]}});
  assert.match(run.stdout,/E0807/);
  assert.match(run.stdout,/No active timer or caller input/);
  assert.doesNotMatch(run.stdout,/Both runs reached/);
  return {x,text:run.stdout,dir,file};
}

test("two actual timeout settlements can leave the original loans with no more work",t=>{
  const {x,text}=confirm(t,stopped);
  assert.ok(x.samePath);
  assert.deepEqual(x.trace.map(s=>s.atMs),[0,3000,3000]);
  assert.deepEqual(x.calls.map(c=>[c.attemptId,c.timeoutMs]),[[1,3000],[2,3000]]);
  assert.match(text,/SQLite replay .*TimedOut #1 at 3s → TimedOut #2 at 3s/);
});

test("earlier deadline first is a different SQLite path to the same state",t=>{
  const {x,text}=confirm(t,reverse);
  assert.equal(x.samePath,false);
  assert.match(text,/different path/);
  assert.match(text,/TimedOut #2 at 1s → TimedOut #1 at 3s/);
  assert.deepEqual(x.choices,[{slot:1,reply:"TimedOut"},{slot:0,reply:"TimedOut"}]);
});

test("one worker replacement settles both abandoned writes, even with ignored replies",async t=>{
  const {x,text,dir,file}=confirm(t,reboot);
  assert.deepEqual(x.trace.slice(1).map(s=>[s.event,s.ignored,s.input.event.attemptId]),
    [1,2].map(i=>["Desk.return_item::UncertainCrash",true,i]));
  assert.equal(x.reboots.length,1);
  assert.match(text,/new worker recovered/);

  // Independently claim both and close the store without any adapter.
  const {machine:m}=await program(gamma,file);
  const dbPath=join(dir,"control.sqlite");
  const open=bootId=>new SqliteGammaStore({dbPath,bootId,nowMs:()=>33});
  const a=open("a");
  try {
    a.createInstance(m,"r",{first:"same",second:"same"});
    assert.equal(a.claimPendingOutbox("r",33,m.protocol.command).length,2);
  } finally { a.close(); }
  const b=open("b");
  try {
    const runner=createRunner(m,b,{execSend:assert.fail,execEmit:assert.fail});
    assert.equal((await runner.pump("r")).abandonedRecovered,2);
    assert.equal(runner.getState("r").state.tag,"First");
    assert.equal(runner.wake("r").kind,"Blocked");
  } finally { b.close(); }
});

test("a stale input or altered SQLite claim cannot support a replay",async t=>{
  const {file}=fixture(t,stopped);
  const {info}=await program(gamma,file);
  const batch=await writeBatches(gamma,file,info.digest);
  batch.control=await batchControl(gamma,file,batch);
  batch.attempts=batchAttempts(batch);
  const replay=()=>replayBatchIdle(gamma,file,batch);
  assert.equal((await replay()).status,"replayed");
  writeFileSync(file,returns);
  assert.equal((await replay()).status,"open");
  writeFileSync(file,stopped);
  const proto=SqliteGammaStore.prototype, original=proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args){
    return original.apply(this,args).map(c=>({...c,timeoutMs:c.timeoutMs-1}));
  });
  const result=await replay();
  assert.equal(result.status,"disagreement");
  assert.equal(result.final,undefined);
});
