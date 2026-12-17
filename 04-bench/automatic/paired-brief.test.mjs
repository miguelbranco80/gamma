// Check the text against plain generated builds and fresh SQLite stores.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { compare } from "../../compiler/bin/model/compare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sources } from "../exp9-field-recalls/recipe.mjs";
import { invoke } from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
function files(t,after,before=sources.original) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-paired-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const paths=["old.gamma","new.gamma"].map(name=>join(dir,name));
  writeFileSync(paths[0],before);
  writeFileSync(paths[1],after);
  return {dir,paths};
}

function review(dir) {
  const run=invoke(dir,gamma,["review","old.gamma","new.gamma","--brief","--out","audit"]);
  assert.equal(run.status,1,run.stdout);
  const report=JSON.parse(readFileSync(join(dir,"audit/report.json")));
  const saved=structuredClone(report);
  const text=brief(report,"audit");
  assert.equal(run.stdout,text+"\n");
  assert.deepEqual(report,saved);
  assert.ok(text.split("\n").length<=11 && text.split("\n").every(s=>s.length<=128));
  return {text,report,search:report.evidence.search};
}

async function replay(file,change,finish=false) {
  const {bindings:{recallMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    db.createInstance(m,"job",change.trace[0].init);
    for (const {event,atMs} of change.trace.slice(1)) {
      assert.equal(atMs,0);
      if (event.attemptId) {
        const [claim]=db.claimPendingOutbox("job",0,m.protocol.command);
        assert.deepEqual([claim.kind,claim.attemptId,claim.claimGen],
          [event.kind.split("::")[0],event.attemptId,event.claimGen]);
      }
      assert.ok(db.dispatchEvent(m,"job",event).accepted);
    }
    if (finish) {
      const [{kind,attemptId,claimGen}]=db.claimPendingOutbox("job",0,m.protocol.command);
      const reply=kind==="Crew.find"?"::Found":"::Issued";
      assert.ok(db.dispatchEvent(m,"job",{kind:kind+reply,attemptId,claimGen,payload:"ticket"}).accepted);
    }
    const inbox=db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(r=>JSON.parse(r.event_json));
    const pending=db.db.prepare("SELECT kind,attempt_id FROM outbox WHERE status='Pending'").all().map(r=>[r.kind,r.attempt_id]);
    return {state:db.getState("job").state,inbox,pending};
  } finally { db.close(); }
}

test("a missing deferred flag can mean an ignore or an immediate handler",async t=>{
  for (const [id,state,event,action] of [
    ["48bf","Sending","Notice","ignored"],["65c1","Checking","Notice","ignored"],
    ["f9ad","Sending","Move","ignored"],["8db1","Checking","Move","handled"],
  ]) {
    const {dir,paths}=files(t,sources[id]);
    const {text,report,search:{change,repeat}}=review(dir);
    assert.equal(report.status,"incompatible");
    assert.match(text,/E0413/);
    assert.ok(text.includes("In "+state+", the previous version deferred "+event+". The new version "+action+" it."));
    assert.match(text,/Replay · start → Notice \{"number":100\}/);
    assert.doesNotMatch(text,/absent|attemptId|serial-1/);
    assert.deepEqual(change.after,{absent:true});
    const [old,next]=await Promise.all(paths.map(file=>replay(file,change)));
    assert.equal(old.state.tag,state);
    assert.deepEqual(old.inbox,[change.trace.at(-1).event]);
    assert.deepEqual(next.inbox,[]);
    assert.equal(next.state.value.yard,action==="handled"?"yard-1":"firstYard-1");
    if (action==="handled") assert.match(text,/v1 changed from "Checking firstYard-1" to "Checking yard-1"/);
    if (event==="Notice") {
      assert.match(text,/Same handling on replay · start → Notice \{"number":100\} .*Notice \{"number":101\} at 0ms/);
      assert.equal(repeat.replayed,true);
      assert.equal(report.evidence.search.explored.repeatSteps,repeat.trace.length);
      assert.deepEqual(repeat.caller,change.caller);
      // Go one reply beyond the printed example. Only the program that
      // saved this caller actually starts the next order.
      const [before,after]=await Promise.all(paths.map(file=>replay(file,repeat,true)));
      assert.equal(before.state.value.notice,101);
      assert.deepEqual(before.pending,[["Crew.dispatch",state==="Sending"?2:3]]);
      assert.deepEqual(after.pending,[]);
      repeat.caller.after.action="handled";
      assert.doesNotMatch(brief(report),/Same handling|101|handled it/);
    } else assert.equal(repeat,undefined);
    const stale=structuredClone(report);
    stale.evidence.search.after.digest="another build";
    assert.doesNotMatch(brief(stale),/new version (ignored|handled)|"number":/);
    const altered=structuredClone(report);
    altered.evidence.search.change.caller.after.action=action==="handled"?"ignored":"handled";
    assert.doesNotMatch(brief(altered),/new version (ignored|handled)|"number":/);
    change.replayed=false;
    assert.doesNotMatch(brief(report),/new version (ignored|handled)|"number":/);
  }
});

test("the first zero and a repeated positive input have separate outcomes on fresh stores",async t=>{
  const {dir,paths}=files(t,sources.a43e);
  const {text,report,search:{change,repeat}}=review(dir);
  assert.equal(report.status,"changed");
  assert.match(text,/Replay · start → Notice \{"number":0\} at 0ms\n  Only the new version had Crew.dispatch #1 pending/);
  assert.match(text,/Another replay · start → Notice \{"number":1\} → Crew.dispatch::Issued → Notice \{"number":1\} at 0ms\n  Only the new version had Crew.dispatch #2 pending/);
  for (const [trial,attempt] of [[change,1],[repeat,2]]) {
    assert.equal(trial.replayed,true);
    const [old,next]=await Promise.all(paths.map(file=>replay(file,trial)));
    assert.deepEqual(old.pending,[]);
    assert.deepEqual(next.pending,[["Crew.dispatch",attempt]]);
  }
  const unrelated=structuredClone(report);
  unrelated.evidence.search.repeat.trace[2].event.claimGen++;
  assert.doesNotMatch(brief(unrelated),/Another replay|#2 pending/);
  unrelated.evidence.search.repeat.trace.splice(2,0,repeat.trace[2]);
  assert.doesNotMatch(brief(unrelated),/Another replay|#2 pending/);
  const other=structuredClone(report);
  other.evidence.search.repeat.after.attemptId=200;
  assert.doesNotMatch(brief(other),/Another replay|#200 pending/);
  assert.match(brief(other),/Crew.dispatch #1 pending/);
  repeat.replayed=false;
  assert.doesNotMatch(brief(report),/Another replay|#2 pending/);
});

const checked=(paths,bounds)=>compare(gamma,paths,bounds,[],{enforced:true});
const render=search=>brief({files:["a","b"],status:"changed",evidence:{search}});

test("a zero-only change, a short budget and a refactor give no second example",async t=>{
  const zeroOnly=sources.original.replace("n.number > log.latest","n.number == 0 || n.number > log.latest");
  const {paths}=files(t,sources.a43e);
  const reverse=await checked(paths.toReversed());
  assert.match(render(reverse),/Only the previous version had Crew.dispatch #2 pending/);
  for (const r of [await checked(files(t,zeroOnly).paths),await checked(paths,{depth:2}),await checked(paths,{revisits:0}),
      await checked(paths,{limit:reverse.explored.steps-1})]) {
    assert.equal(r.change.trace[1].event.payload.number,0);
    assert.ok(r.explored.steps<=r.bounds.limit && r.explored.depth<=r.bounds.depth);
    assert.equal(r.repeat,undefined);
  }
  const same=await checked(files(t,sources["6ce2"]).paths,{depth:1});
  assert.equal(same.change,undefined);
  assert.equal(same.repeat,undefined);
});

test("repeated scalar callers can differ, while a timer has no caller disposition",async t=>{
  const counter=`module Counter
version 1
event { Add(Nat) }
states v1 { Ready Full }
machine Counter {
  init() => enter Ready
  state Ready { on Add(n) => enter Full }
  state Full { defer Add }
}`;
  const {paths}=files(t,counter.replace("defer Add","ignore Add"),counter);
  const r=await checked(paths);
  assert.match(render(r),/Same handling on replay · start → Add 100 → Add 101/);
  assert.equal((await checked(paths,{limit:r.explored.steps-1})).repeat,undefined);
  const alarm=counter.replace("state Full { defer Add }","state Full after 2s => Wake { ignore Add defer Wake }");
  const timed=await checked(files(t,alarm.replace("defer Wake","ignore Wake"),alarm).paths);
  assert.equal(timed.change.path,"deferred");
  assert.equal(timed.change.caller,undefined);
  assert.doesNotMatch(render(timed),/handled it|ignored it|"at":/);
});

test("a stay still ran a handler, and the brief never clips or normalizes caller data",async t=>{
  const stage=`module Stage
version 1
event { Book(String) Open }
states v1 { Dark Lit terminal Done }
machine Stage {
  init() => enter Dark
  state Dark { defer Book on Open => enter Lit }
  state Lit { ignore Open on Book(name) => enter Done }
}`;
  const {paths}=files(t,stage.replace("defer Book","on Book(name) => stay Dark"),stage);
  const result=await checked(paths);
  assert.match(render(result),/deferred Book. The new version handled it/);
  assert.match(render(await checked(paths.toReversed())),/handled Book. The new version deferred it/);
  const d=result.change;
  for (const payload of ["a  b","abc".repeat(60)]) {
    d.trace[1].event.payload=payload;
    assert.match(render(result),/Replay · start → Book at 0ms/);
    assert.doesNotMatch(render(result),/a b|abc/);
  }
  d.caller.event="Open";
  assert.doesNotMatch(render(result),/handled it|ignored it/);
  d.caller.event="Book";
  d.trace[1].event.claimGen=1;
  assert.doesNotMatch(render(result),/handled it|ignored it/);
  delete d.trace[1].event.claimGen;
  delete d.caller;
  assert.doesNotMatch(render(result),/handled it|ignored it/);
});
