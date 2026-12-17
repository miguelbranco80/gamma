// Independent schedules for both the exact six-day payout and small
// file-backed versions. The schedules never consult the computed bound.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { issueSpacing } from "../../compiler/bin/model/elapsed-counts.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout = "04-bench/exp2-payout/";
async function example(t,span,delay=5,inclusive=false,reset=true) {
  const original = stripped(payout+"payout.gamma");
  const source = original.replace("now + 6d","now + "+(span ? span+"s" : "6d"))
    .replace("after 5s => RetryNow","after "+delay+"s => RetryNow")
    .replace("on RetryNow =>\n      if now >= p.safe_until","on RetryNow =>\n      if now "+(inclusive?">":">=")+" p.safe_until")
    .replace("p.attempts + 1",reset?"1":"p.attempts + 1");
  const dir = mkdtempSync(join(tmpdir(),"payout-window-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  writeFileSync(join(dir,"approval.gamma"),stripped(payout+"approval.gamma"));
  const {bindings:{payoutFlowMachine:m},digest} = await compile(gamma,file);
  return {m,dir,file,digest};
}

// Real generated decisions with simulated crash replies and time. No
// storage, provider or scheduler runs in this long example.
test("the executable reaches the six-day upper bound, then reconciles",async t=>{
  const {m,file,digest}=await example(t);
  const args={req:"i",amount:19},ctx=m.extractContext(args),start=123456;
  let now=start,next=1,decisions=1,count=0,first,last;
  const alloc=()=>next++;
  m.protocol.arguments(args);
  m.protocol.context(ctx);
  const init=m.init(args,alloc,now,ctx);
  m.protocol.decision(m.version,init,ctx);
  let state=init.nextState;
  function step(event){
    m.protocol.event(event);
    const r=m.step(state,event,alloc,now,ctx);
    m.protocol.decision(m.version,r,ctx);
    assert.ok(!r.deferred);
    state=r.nextState;
    decisions++;
    return r;
  }
  function settle(c,reply){
    const ev={kind:c.kind+"::"+reply,attemptId:c.attemptId,claimGen:1};
    if(reply==="UncertainCrash")ev.payload={attemptId:c.attemptId};
    return step(ev);
  }
  for(const c of init.outboxCmds)settle(c,"Pass");
  let a=step({kind:"Approve",payload:{who:"sam",sig:"sig:i:sam",epoch:1}});
  while(state.tag==="Paying"){
    assert.ok(++count<=103680);
    assert.equal(state.value.attempts,1);
    const [c]=a.outboxCmds;
    assert.equal(a.outboxCmds.length,1);
    assert.equal(c.kind,"Bank.bank_payout");
    assert.equal(c.safeUntilMs,start+518400000);
    assert.equal(c.payload.amount,19);
    assert.equal(c.payload.key,"payout:i");
    first??=now;
    last=now;
    const [lookup]=settle(c,"UncertainCrash").outboxCmds;
    assert.equal(lookup.kind,"Bank.bank_lookup");
    const w=settle(lookup,"NotFound");
    assert.equal(state.tag,"RetryWait");
    assert.equal(w.timers.length,1);
    const [timer]=w.timers;
    assert.deepEqual(timer,{name:"RetryNow",delayMs:5000});
    now+=timer.delayMs;
    a=step({kind:timer.name,timerId:count+2,payload:{at:now}});
  }
  assert.equal(state.tag,"NeedsReconciliation");
  assert.equal(count,103680);
  assert.equal(first,start);
  assert.equal(last-start,518395000);
  assert.equal(now-start,518400000);
  assert.equal(a.outboxCmds.length,0);
  assert.equal(decisions,311044);
  const report = await issueCutoffs(gamma,file,digest);
  assert.equal(report.elapsed.rows[0].upperBound,count);
});

// File-backed runs reopen after each durable claim. A fresh boot ID
// forces recovery without waiting for the usual response timeout.
async function oracle({m,dir},span,delay,inclusive,reset,early,late=0) {
  let now=3210,seq=0,queued=0,expired=0,lookups=0;
  const dbPath=join(dir,(early?"early":"office")+late+".sqlite");
  const open=()=>new SqliteGammaStore({dbPath,bootId:"owner"+(++seq),nowMs:()=>now});
  let db=open();
  const boot=()=>{ db.close(); db=open(); };
  const instance="i";
  const approve=()=>db.dispatchEvent(m,instance,{kind:"Approve",payload:{who:"sam",sig:"sig:i:sam",epoch:1}});
  const claim=()=>db.claimPendingOutbox(instance,now,m.protocol.command);
  const used=[];
  const pump=()=>createRunner(m,db,{
    execEmit(){},
    async execSend(c){
      assert.equal(c.kind,"Bank.bank_lookup");
      lookups++;
      return {tag:"NotFound"};
    }
  }).pump(instance);
  try {
    db.createInstance(m,instance,{req:instance,amount:101});
    if(early)assert.ok(approve().deferred);
    const checks=claim();
    for(const c of early?checks:checks.toReversed()){
      now+=13;
      assert.ok(db.dispatchEvent(m,instance,{kind:c.kind+"::Pass",attemptId:c.attemptId,claimGen:c.claimGen}).accepted);
    }
    if(!early)assert.ok(approve().accepted);
    const start=now, cutoff=now+1000*span;
    while(db.getState(instance).state.tag==="Paying"){
      assert.ok(++queued<1000);
      used.push(now-start);
      if(now>=cutoff) {
        expired+=(await pump()).intentsExpired;
        break;
      }
      const p=claim();
      assert.equal(p.length,1);
      assert.equal(p[0].kind,"Bank.bank_payout");
      assert.equal(p[0].safeUntilMs,cutoff);
      assert.equal(p[0].payload.amount,101);
      boot();
      const res=await pump();
      assert.equal(res.abandonedRecovered,1);
      assert.equal(res.intentsDispatched,1);
      if(!reset&&queued===5)break;
      assert.equal(db.getState(instance).state.tag,"RetryWait");
      const [{name,timerId,dueAtMs}]=db.findDueTimers(instance,Number.MAX_SAFE_INTEGER);
      assert.equal(name,"RetryNow");
      assert.equal(dueAtMs,now+delay*1000);
      now=dueAtMs+late;
      assert.ok(db.dispatchEvent(m,instance,{kind:name,timerId,payload:{at:dueAtMs}}).accepted);
    }
    assert.equal(db.getState(instance).state.tag,"NeedsReconciliation");
    const writes=db.db.prepare("SELECT safe_until_ms FROM outbox WHERE kind='Bank.bank_payout'").all();
    assert.deepEqual(writes.map(r=>r.safe_until_ms),used.map(()=>cutoff));
    const temporal=1+Math.floor((span*1000-Number(!inclusive))/(delay*1000+late));
    assert.equal(queued,reset?temporal:Math.min(5,temporal));
    assert.equal(queued,lookups+expired);
    return {queued,lookups,expired,last:used.at(-1)};
  }finally{db.close()}
}

test("27 file-backed runs across strict, inclusive, late and counter-limited versions",async t=>{
  const versions = [[15,5,false,true],[16,5,false,true],[20,5,false,true],[20,5,true,true],[32,5,false,true],
    [60,5,false,false],[80,2,false,true],[95,7,false,true],[1200,3,false,true]];
  let queued=0,expired=0;
  for (const params of versions) {
    const f=await example(t,...params);
    const a=await oracle(f,...params,true), b=await oracle(f,...params,false), c=await oracle(f,...params,true,59);
    assert.deepEqual(a,b);
    const report=await issueCutoffs(gamma,f.file,f.digest);
    const r=report.elapsed.rows[0];
    assert.equal(r.inclusive,params[2]);
    assert.equal(r.spacingMs,params[1]*1000);
    assert.equal(r.offsetMs,params[0]*1000);
    if (params[3]) assert.equal(a.queued,r.upperBound);
    else assert.deepEqual([a.queued,r.upperBound],[5,12]);
    for (const run of [a,b,c]) {
      assert.ok(run.queued<=r.upperBound);
      queued+=run.queued;
      expired+=run.expired;
    }
  }
  assert.deepEqual({queued,expired},{queued:1437,expired:2});
});

// Exhaust the tiny caller/relative-alarm graphs. These are synthetic
// shapes for checking the distance pass, independent of the compiler.
test("minimum spacing agrees with direct simple-path enumeration",()=>{
  let count=0, hits=new Map();
  for (const n of [1,2,3]) {
    const states=Array.from({length:n},(_,i)=>"S"+i), gap=[1,2,4];
    const timers=states.map((state,i)=>({state,event:"Alarm"+i,delayMs:gap[i]}));
    const source={states:Object.fromEntries(timers.map(t=>[t.state,{timer:t.event,defer:[]}]))};
    const inputs={timers:new Set(timers.map(t=>t.event)),events:new Set(["Caller"])};
    const p={info:{digest:"r"},machine:{source,inputs}};
    const report={program:p.info,status:"analyzed",traces:timers.map(t=>
        [{atMs:0},{atMs:t.delayMs,event:{kind:t.event,timerId:1,payload:{at:t.delayMs}}}])};
    const action=(i,j,b,t)=>({from:states[i]??null,event:t?timers[i].event:i<0?null:"Caller",
        routes:[{to:states[j],entered:true,sends:b?[{operation:"Service.op."+(i%2?"left":"right"),kind:"write"}]:[]}]});
    const base=2*n+1;
    for(let code=0;code<base**(2*n);code++){
      let q=code;
      const adj=states.map(()=>[]),seeds=new Set([0]);
      const handlers=[action(-1,0,true,false)];
      for(let i=0;i<n;i++)for(let trigger=0;trigger<2;trigger++){
        const k=q%base;
        q=Math.floor(q/base);
        if(!k)continue;
        const j=(k-1)%n,b=k>n,d=trigger?gap[i]:0;
        adj[i].push([j,b,d]);
        if (b)seeds.add(j);
        handlers.push(action(i,j,b,trigger));
      }
      let shortest=Infinity;
      // The first subsequent write stops this path. Any cycle preceding
      // it can be deleted because every label has nonnegative duration.
      function dfs(i,seen,spent) {
        seen=seen|(1<<i);
        for(const [next,send,elapsed] of adj[i]){
          if(send)shortest=Math.min(shortest,spent+elapsed);
          else if(!(seen&(1<<next)))dfs(next,seen,spent+elapsed);
        }
      }
      for(const i of seeds)dfs(i,0,0);
      const r=issueSpacing({digest:"r",states,callers:["Caller"],handlers,timers,entryTimers:timers},p,report,"Service.op");
      assert.equal(r?.spacingMs,shortest>0&&Number.isFinite(shortest)?shortest:undefined,n+" "+code);
      hits.set(shortest,(hits.get(shortest)??0)+1);count++;
    }
  }
  assert.equal(count,118283);
  assert.deepEqual([hits.get(Infinity),hits.get(0)],[8277,87542]);
});
