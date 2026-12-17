// node --test 04-bench/parallel-replies/batch-attempts.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { runTlc, tlcSummary } from "../../compiler/tlc.mjs";
import { batchAttempts } from "../../compiler/bin/model/batch-attempts.mjs";
import { auditAttempts, idleTrace } from "../../compiler/bin/model/batch-attempts-graph.mjs";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { compile, hash, read } from "../../compiler/bin/model/load.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";

const root=resolve(import.meta.dirname,"../..");
const gamma=join(root,"compiler/bin/gamma");
const jar=resolve(process.env.TLC_JAR ?? join(root,"tools/tla2tools.jar"));
const returns=subjects.find(s=>s.id==="returns/parallel").source;
const crates=read(join(import.meta.dirname,"../automatic/crates.gamma"));
const retry="send Desk.return_item(s.a.code, timeout: 3s)";
const reset=returns.replace(retry+"\n      stay First",
  retry+"\n      "+retry.replace("s.a","s.b")+"\n      enter First");
const violation=/Error: Temporal propert(y EveryAttempt was|ies were) violated/;

function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-attempt-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

async function check(t,text,status="checked") {
  const dir=temp(t), file=join(dir,"app.gamma");
  writeFileSync(file,text);
  const {digest}=await compile(gamma,file);
  const batch=await writeBatches(gamma,file,digest);
  batch.control=await batchControl(gamma,file,batch);
  const result=batchAttempts(batch,dir);
  assert.equal(result.status,status,result.reason);
  const view=name=>read(join(dir,"batch-attempts",name));
  const model=view("BatchAttempts.tla"), config=view("BatchAttempts.cfg");
  assert.equal(result.digest,digest);
  assert.equal(result.model,hash(model));
  assert.equal(result.config,hash(config));
  assert.equal(result.labels,hash(view("names.json")));
  const labels=JSON.parse(view("names.json"));
  assert.equal(labels.digest,digest);
  assert.deepEqual(labels.replies,batch.tags);
  return {batch,result,model,config,dot:view("Control.dot"),log:view("tlc.log")};
}

// Re-run TLC after changing only the generated TLA+. Even when the
// temporal property passes, the entire marked graph must still agree.
function change(t,{batch,model,config},from,to,failure) {
  const cwd=temp(t), source=model.replace(from,to);
  assert.notEqual(source,model);
  writeFileSync(join(cwd,"BatchAttempts.tla"),source);
  writeFileSync(join(cwd,"BatchAttempts.cfg"),config);
  const run=runTlc(["-XX:+UseParallelGC","-Xmx512m","-cp",jar,"tlc2.TLC","-workers","1",
    "-fp","0","-seed","1","-cleanup","-dump","dot,actionlabels","Control.dot","BatchAttempts.tla"],
    {cwd,encoding:"utf8",timeout:60000});
  assert.ifError(run.error);
  const log=run.stdout+run.stderr, {states,success}=tlcSummary(log,run.status);
  if (failure) {
    assert.equal(success,false);
    assert.match(log,failure);
    return;
  }
  assert.ok(success,log.slice(-1200));
  const summary=log.split(/\r?\n/).findLast(l=>l.includes(" distinct states found"));
  const generated=Number(summary.split(" ")[0].replaceAll(",",""));
  return auditAttempts(batch.control,read(join(cwd,"Control.dot")),states,generated);
}

test("the second position can answer forever while the first waits",async t=>{
  for (const [text,tag,initial,states,transitions,nodes,choices] of [
    [returns,"First",3,45,318,3,9],[crates,"Three",4,112,1238,4,18],
  ]) {
    const p=await check(t,text), r=p.result;
    assert.deepEqual(r.graph,{initial,states,transitions,nodes,choices});
    assert.equal(r.fairness,"oldest-or-entry");
    assert.deepEqual(r.starvation,{node:0,tag,prefix:[],repeat:{slot:1,reply:"TimedOut"}});
    change(t,p,"AnyReply == FALSE","AnyReply == TRUE",violation);
    change(t,p,"[](watch # 0 => <> (watch=0))","<> (pc \\in Done)",violation);
  }
});

test("entry may cancel every oldest attempt, even when the queue size never changes",async t=>{
  const p=await check(t,reset);
  assert.equal(p.result.fairness,"any-reply");
  assert.equal(p.result.starvation,undefined);
  change(t,p,"/\\ WF_vars(Service)","",violation);
  change(t,p,"[](watch # 0 => <> (watch=0))","[]<> (slot=1 \\/ pc \\in Done)",violation);
});

test("the first replacement loop can arise later, after all launch attempts retired",async t=>{
  const late=reset.replace("close s.a","close s.a\n      send Desk.return_item(s.b.code, timeout: 3s)");
  const p=await check(t,late);
  assert.equal(p.result.fairness,"oldest-or-entry");
  assert.deepEqual(p.result.starvation,{node:1,tag:"Second",prefix:[{slot:0,reply:"Filed"}],
    repeat:{slot:1,reply:"TimedOut"}});
  change(t,p,"AnyReply == FALSE","AnyReply == TRUE",violation);
});

test("a retry that disappears can drain the queue outside a terminal",async t=>{
  const ignored=returns.replace("on Desk.return_item::{TimedOut | UncertainCrash}",
    "ignore Desk.return_item::TimedOut\n    on Desk.return_item::UncertainCrash");
  for (const text of [returns.replace(retry,""),ignored]) {
    const p=await check(t,text,"idle");
    assert.match(p.log,/Error: Deadlock reached/);
    assert.equal(p.result.graph,undefined);
    assert.equal(p.result.idle.tag,"First");
    assert.throws(()=>idleTrace(p.batch.control,p.log.replace("slot = 1","slot = 9")),
      /Unreproducible batch deadlock step/);
    assert.deepEqual(p.result.idle.prefix,Array(2).fill({slot:0,reply:"TimedOut"}));
  }
});

test("the marked graph catches omitted positions, wrong retirement and a stronger service assumption",async t=>{
  const p=await check(t,returns.replace("code: second","code: first"));
  assert.equal(p.batch.bodies.length,1);
  assert.equal(p.result.fairness,"oldest-or-entry");
  for (const [from,to] of [
    ["watch \\in 0..pending","watch = 0"],
    ["r.src=pc /\\","i=1 /\\ r.src=pc /\\"],
    ["watch' \\in 0..size","watch'=0"],
    ["r.enter=1 \\/ i=watch","TRUE"],
    ["AnyReply \\/ i=1 \\/ r.enter=1","i=1"],
    ["turn' = 1-turn","turn' = 0"],
  ]) assert.throws(()=>change(t,p,from,to),/Different initial batch markings|Missing marked step/);
});

test("a changed survivor order, a stale source or incomplete branches fail closed",async t=>{
  const {batch:b,result:{graph:g},dot}=await check(t,crates);
  const audit=(control,raw=dot)=>auditAttempts(control,raw,g.states,g.transitions+g.initial);
  const wrong=structuredClone(b.control);
  wrong.nodes[0].steps.find(e=>e.slot===1 && e.reply==="TimedOut").keep.reverse();
  assert.throws(()=>audit(wrong),/Missing marked step/);
  assert.throws(()=>audit(b.control,dot.replace(/^.* -> .*\n/m,"")),/size disagrees/);
  for (const edit of [
    c=>c.digest="old", c=>c.handlers.shift(), c=>c.nodes[0].steps.pop(),
    c=>c.nodes[0].steps.push(c.nodes[0].steps[0]), c=>c.maxPending=1,
  ]) {
    const altered=structuredClone(b);
    edit(altered.control);
    assert.equal(batchAttempts(altered).status,"disagreement");
  }
  assert.equal(batchAttempts({}).status,"unsupported");
});

const live = db=>db.db.prepare("SELECT attempt_id FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id")
  .all().map(row=>row.attempt_id);

// Independent raw adapter and SQLite check. Leave call #1 unresolved
// and explicitly drive later work with overlapping pump calls. A host
// awaiting the first entire round would wait instead.
test("a live adapter can hold the oldest through 64 younger replies despite lease expiry",async t=>{
  for (const text of [returns,reset]) {
    const file=join(temp(t),"app.gamma");
    writeFileSync(file,text);
    const {bindings:{returnsMachine:m}}=await compile(gamma,file);
    const hold=Promise.withResolvers();
    let now=0, first;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>now,leaseDurationMs:500});
    const runner=createRunner(m,db,{
      execEmit(){assert.fail("No emits");},
      execSend(c){
        if (c.attemptId===1) return hold.promise;
        now+=c.timeoutMs;
        return {tag:"TimedOut"};
      },
    });
    const ids=()=>live(db);
    try {
      runner.create("desk",{first:"A",second:"B"});
      first=runner.pump("desk");
      await turn();
      if (text===returns) {
        assert.deepEqual(ids(),[1,3]);
        for (let n=2;n<=64;n++) {
          const stats=await runner.pump("desk");
          assert.equal(stats.abandonedRecovered,0);
          assert.equal(stats.intentsDispatched,1);
          assert.deepEqual(ids(),[1,n+2]);
        }
        assert.equal(now,192000);
      } else assert.deepEqual(ids(),[3,4]);
      hold.resolve({tag:"Filed"});
      await first;
      assert.deepEqual(ids(),text===returns ? [67] : [3,4]);
      assert.equal(runner.getState("desk").state.tag,text===returns?"Second":"First");
    } finally {
      hold.resolve({tag:"Filed"});
      try { await first; } finally { db.close(); }
    }
  }
});

// The generated managed client races each call against its own timer.
// Adapters ignore abort and never return a timeout. The fake clock drives
// real AbortSignals, SQLite commits and the background pump.
test("the managed client settles the oldest at 3 s, even with 64 faster sibling timeouts", async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
  const faster=returns.replace("y.code, timeout: 3s","y.code, timeout: 100ms")
    .replace("s.a.code, timeout: 3s","s.a.code, timeout: 46ms");
  const tick=async ms=>{ t.mock.timers.tick(ms); await turn(); await turn(); };
  for (const text of [returns,faster]) {
    const file=join(temp(t),"app.gamma");
    writeFileSync(file,text);
    const {bindings:{createReturns}}=await compile(gamma,file);
    const hold=Promise.withResolvers(), signals=new Map(), errors=[], trace=[];
    const start=Date.now(), nowMs=()=>Date.now()-start;
    const client=createReturns({db:":memory:",leaseDurationMs:500,nowMs,
      onPumpError:e=>errors.push(e),onTrace:x=>{ if (x.phase==="Step") trace.push(x.eventKind); },
      externals:{Desk:{returnItem(_,ctx){
        signals.set(ctx.attemptId,ctx.signal);
        return ctx.attemptId===1 ? hold.promise : new Promise(()=>{});
      }}},
    });
    try {
      client.create("desk",{first:"A",second:"B"});
      client.start();
      await tick(0);
      if (text===faster) {
        for (let n=1;n<=64;n++) {
          await tick(n===1?100:46);
          assert.deepEqual(live(client.store),[1,n+2]);
          assert.equal(signals.get(n+1).aborted,true);
        }
        assert.equal(nowMs(),2998);
      }
      await tick(2999-nowMs());
      assert.equal(signals.get(1).aborted,false);
      assert.deepEqual(live(client.store),text===returns ? [1,2] : [1,66]);
      await tick(1);
      assert.equal(signals.get(1).aborted,true);
      hold.resolve({tag:"Filed"});
      await tick(0);
      assert.deepEqual(live(client.store),text===returns ? [3,4] : [66,67]);
      assert.deepEqual(trace,Array(text===returns?2:65).fill("Desk.return_item::TimedOut"));
      assert.equal(client.get("desk").state.tag,"First");
      assert.deepEqual(errors,[]);
    } finally { await client.close(); }
  }
});

test("review analyzes ordered writes and fails on a confirmed stop", t=>{
  for (const [source,status] of [[returns,"checked"],[returns.replace(retry,""),"idle"]]) {
    const dir=temp(t), file=join(dir,"app.gamma"), out=join(dir,"report");
    writeFileSync(file,source);
    const run=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:90000});
    assert.ifError(run.error);
    assert.equal(run.status,status==="idle"?1:0,run.stdout+run.stderr);
    const r=JSON.parse(read(join(out,"report.json")));
    assert.equal(r.evidence.current.status,status==="idle"?"counterexample":"analyzed");
    assert.equal(r.status,status==="idle"?"failed":"analyzed");
    assert.doesNotMatch(run.stdout,/E0804/);
    if (status==="idle") assert.equal(r.evidence.deadlock.status,"replayed");
    else assert.equal(r.evidence.currentExecutions.ordered.status,"matched");
    const a=r.evidence.writeBatches.attempts;
    assert.equal(a.status,status,a.reason);
    const copy=join(out,"current","batch-attempts");
    assert.equal(a.model,hash(read(join(copy,"BatchAttempts.tla"))));
    if (status==="idle") {
      assert.match(run.stdout,/TLC can reach First with no pending requests before completion/);
      assert.match(run.stdout,/TimedOut at position 1 → TimedOut at position 1/);
      assert.equal(a.fairness,undefined);
      assert.equal(a.execution.samePath,true);
      assert.match(run.stdout,/SQLite stopped on the same path/);
    } else {
      assert.match(run.stdout,/Assumption .*oldest or a state entry cancels it/);
      assert.match(run.stdout,/Without fair service in First/);
      assert.equal(a.graph.states,45);
      assert.ok(read(join(copy,"Control.dot")).includes('label="Next"'));
    }
  }
});
