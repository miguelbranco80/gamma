import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { printTimerPaths,timerPaths } from "../../compiler/bin/model/timer-paths.mjs";
import { checkTimerRearm } from "../../compiler/bin/model/timer-rearm.mjs";
import { invoke,stripped } from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const archive=stripped("04-bench/exp6-first-use/files/main.gamma");
const timed=tag=>archive.replace("state "+tag+"(current) {",
  "state "+tag+"(current) after 30s => TooSlow {\n    on TooSlow => enter Conflict(sha256)");

async function check(t,src,status="analyzed") {
  const dir=mkdtempSync(join(tmpdir(),"gamma-rearm-")),file=join(dir,"app.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,src);
  const p=await enforcedProgram(gamma,file,await enforcedProgram(gamma,file));
  const result=await timerPaths(gamma,file,p.info.digest,dir);
  assert.equal(result.status,status,result.error);
  const [row]=result.timers,repeat=row?.repeat;
  if (repeat) {
    assert.equal(row.status,"renewable");
    const {proof,edges,minMs,maxMs}=repeat;
    assert.deepEqual(checkTimerRearm(gamma,p,JSON.parse(JSON.stringify(proof))),{edges,minMs,maxMs});
    assert.equal(repeat.second.replacement.dueAtMs,row.sample.replacement.dueAtMs+maxMs);
    assert.deepEqual(repeat.second.start,row.sample.replacement);
  }
  return {p,result,row,repeat,dir};
}

// Reopen the real SQLite file before every attempt. These schedules
// use different input values and times from the examples in the proof.
async function receipts({p,dir},publishing,fixed=false) {
  let now=0,sent=0,since=0,generation=1;
  for (let boot=0;boot<=81;boot++) {
    const db=new SqliteGammaStore({dbPath:join(dir,"restart.db"),bootId:"test-"+boot,nowMs:()=>now});
    try {
      const runner=createRunner(p.machine,db,{async execSend(c) {
        const i=sent++;
        assert.equal(c.attemptId,i+1);
        assert.equal(c.claimGen,1);
        if (publishing && i===0) { assert.equal(c.kind,"Vault.inspect"); return {tag:"Vacant"}; }
        if (publishing && i%2===1) { assert.equal(c.kind,"Vault.publish"); now+=5000; return {tag:"TimedOut"}; }
        assert.equal(c.kind,publishing?"Vault.lookup":"Vault.inspect");
        now+=publishing?[0,1,4999,340][i/2%4]:[1,120,4999,6][i%4];
        if (!fixed) { since=now; generation++; }
        return {tag:publishing?"Absent":"Unavailable"};
      }});
      if (!boot) runner.create("f",{id:"upload",data:"body",sha256:"digest"});
      if (boot===81) now=since+30000;
      const wasDue=now>=since+30000;
      const {timersFired}=await runner.pump("f");
      const tag=runner.getState("f").state.tag;
      const timers=db.findDueTimers("f",Number.MAX_SAFE_INTEGER);
      if (wasDue) {
        assert.equal(timersFired,1);
        assert.equal(tag,"Conflict");
        assert.deepEqual(timers,[]);
        return [sent,generation,since+30000];
      }
      assert.equal(timersFired,0);
      if (publishing && boot%2===1) {
        assert.equal(tag,"Reconciling");
        assert.deepEqual(timers,[]);
      } else {
        assert.equal(tag,publishing?"Publishing":"Checking");
        assert.deepEqual(timers.map(t=>[t.timerId,t.dueAtMs]),[[generation,since+30000]]);
      }
    } finally { db.close(); }
  }
}

test("a timely answer can keep restarting an alarm meant to cap retries",async t=>{
  const a=await check(t,timed("Checking"));
  assert.deepEqual([a.repeat.minMs,a.repeat.maxMs],[1,4999]);
  assert.deepEqual(a.repeat.edges.map(e=>e.event),["Vault.inspect::Unavailable"]);
  assert.deepEqual(await receipts(a,false),[81,82,132521]);
  const r=invoke(a.dir,gamma,["review","app.gamma","--brief","--out","report"]);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/TooSlow can keep moving/);
  const e=JSON.parse(readFileSync(join(a.dir,"report/report.json"))).evidence;
  assert.equal(e.currentRenewals.timers[0].status,"fixed");
  assert.deepEqual(e.currentTimerPaths.timers[0].repeat.proof,a.repeat.proof);
  const b=await check(t,timed("Checking").replace("enter Checking(sha256)\n    }","stay Checking(sha256)\n    }"));
  assert.equal(b.row,undefined);
  assert.deepEqual(await receipts(b,false,true),[23,1,30000]);
});

test("a write timeout and an absent lookup can restore the same write and alarm",async t=>{
  const a=await check(t,timed("Publishing"));
  assert.deepEqual([a.repeat.minMs,a.repeat.maxMs],[5000,9999]);
  assert.deepEqual(a.repeat.edges.map(e=>e.event),["Vault.publish::TimedOut","Vault.lookup::Absent"]);
  assert.deepEqual(await receipts(a,true),[81,41,283400]);
  const log=[];
  printTimerPaths(a.result,line=>log.push(line));
  assert.match(log.join("\n"),/Vault.publish::TimedOut then Vault.lookup::Absent can keep postponing TooSlow/);
  const {digest,...data}=structuredClone(a.repeat.proof);
  data.word[0].command.payload.body="other";
  assert.throws(()=>checkTimerRearm(gamma,a.p,{...data,digest}),/Changed/);
  assert.throws(()=>checkTimerRearm(gamma,a.p,{...data,digest:hash(JSON.stringify(data))}),/restore/);
});

const scan=`module Poll
version 1
external Index { send readonly inspect(id: Nat, timeout: Duration) -> Busy | Ready | TimedOut }
states v1 { Checking(Nat) terminal Done terminal Stopped }
machine Poll uses Index {
  init() => { send Index.inspect(1, timeout: 10ms) enter Checking(1) }
  state Checking(n) after 30ms => Cutoff {
    on Cutoff => enter Stopped
    on Index.inspect::{Ready | TimedOut} => enter Done
    on Index.inspect::Busy => { send Index.inspect(n, timeout: 10ms) enter Checking(n) }
  }
}`;

test("clock reads, attempt IDs and changed work can defeat an apparent repeat",async t=>{
  const a=await check(t,scan);
  assert.deepEqual([a.repeat.minMs,a.repeat.maxMs],[1,9]);
  const action="send Index.inspect(n, timeout: 10ms) enter Checking(n)";
  for (const replacement of [
    "if now >= 22ms { enter Done } else { "+action+" }",
    "let a = send Index.inspect(n, timeout: 10ms) if a < 4 { enter Checking(n) } else { enter Checking(9) }",
    action.replace("inspect(n","inspect(n+1"),
    action.replace("Checking(n)","Checking(n+1)"),
  ]) {
    const b=await check(t,scan.replace(action,replacement));
    assert.ok(b.row.sample,replacement);
    assert.equal(b.repeat,undefined,replacement);
  }
  const limited=scan.replace("send readonly inspect(id: Nat, timeout: Duration) -> Busy | Ready | TimedOut",
    "send inspect(id: Nat, timeout: Duration, safe_until: Instant) -> Busy | Ready | TimedOut | Expired | UncertainCrash")
    .replace("machine Poll uses","machine Poll(stop: Instant) uses")
    .replaceAll("timeout: 10ms)","timeout: 10ms, safe_until: stop)")
    .replace("Ready | TimedOut}","Ready | TimedOut | Expired | UncertainCrash}");
  assert.equal((await check(t,limited)).repeat,undefined);
});

test("corrupting only the third stored alarm defeats confirmation",async t=>{
  const previous=SqliteGammaStore.prototype.findDueTimers;
  t.mock.method(SqliteGammaStore.prototype,"findDueTimers",function(...args) {
    this.db.exec("UPDATE timers SET due_at_ms=77 WHERE timer_id=3 AND status='Active'");
    return previous.call(this,...args);
  });
  const {result,row}=await check(t,timed("Checking"),"disagreement");
  assert.match(result.disagreement.error,/active timer/);
  assert.ok(row.sample);
  assert.equal(row.repeat,undefined);
});
