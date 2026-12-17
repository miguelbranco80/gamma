import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {exchanges} from "../../compiler/bin/model/exchanges.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {program} from "../../compiler/bin/model/upgrade-store.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {checkContinuation,checkStart} from "./exchange-store.mjs";

const two=readFileSync(new URL("../auto-holdout/dispatch/dispatch.gamma",import.meta.url),"utf8")
  .replace("None => hill","None => None").replace("None => pier","None => None");

test("review reconstructs two exchanges before the same scheduled write",async t=>{
  const {file,dir}=fixture(t,two), out=join(dir,"proofs");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:120000});
  const {evidence:{currentExchanges:r}}=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed",r.error);
  assert.doesNotMatch(text,/No matching write confirmed/);
  assert.ok(r.explored.replyPrefixes.decisions<=r.bounds.decisions);
  assert.equal(r.explored.replyPrefixes.replays,2);
  const witnesses=r.rows.filter(row=>!row.insertedInput && (row.example || row.pairs));
  assert.deepEqual(witnesses.map(row=>row.event).sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
  for (const row of witnesses) {
    assert.ok(text.includes(row.event+" in Collecting → Press.book · later"));
    assert.equal(row.fields.find(x=>x.name==="order").determinedBy,"sameStart");
    const initial=row.pairs.filter(p=>!["continuation","startVariation"].includes(p.from));
    const sides=row.example?[row.example]:initial.flatMap(p=>[p.before,p.after]);
    assert.ok(sides.length);
    for (const {inputs,anchor,request,write,answer} of sides) {
      assert.equal(inputs.length,4);
      assert.equal(inputs.at(-1).event.kind,"Select");
      assert.equal(write.atMs,10000);
      assert.equal(write.attemptId,3);
      assert.equal(write.kind,"Press.book");
      assert.deepEqual(answer,inputs[anchor].event);
      assert.equal(answer.kind,row.event);
      assert.equal(request.attemptId,answer.attemptId);
      assert.equal(request.kind,row.request);
      const [a,b]=inputs.slice(1,-1).toSorted((x,y)=>x.event.attemptId-y.event.attemptId).map(x=>x.event.payload);
      const q=b.cents<a.cents || b.cents===a.cents && b.ready<a.ready ? b : a;
      assert.deepEqual(write.payload,{order:inputs[0].init.order,quote:q});
      assert.equal(write.safeUntilMs,Math.min(q.ready,q.expires));
    }
    for (const {before:a,after:b} of row.pairs??[]) {
      assert.deepEqual(a.request.payload,b.request.payload);
      assert.deepEqual(a.answer.payload,b.answer.payload);
      assert.notDeepEqual(a.write.payload,b.write.payload);
    }
  }
  const extra=r.rows.filter(row=>row.insertedInput);
  assert.match(text,/SQLite also reached Press\.book after .*Busy/);
  assert.deepEqual(extra.map(row=>row.event).sort(),["Press.quote.hill::Busy","Press.quote.pier::Busy","Revise","SetBudget"]);
  assert.ok(r.explored.insertions.decisions<=r.bounds.decisions && r.explored.insertions.replays<=r.bounds.replays);
  const {machine}=await program(gamma,file);
  for (const row of extra) {
    const initial=row.pairs.filter(p=>!["continuation","startVariation"].includes(p.from));
    assert.ok(initial.length);
    for (const {before,after} of initial) {
      assert.deepEqual(before.request?.payload,after.request?.payload);
      assert.deepEqual(before.answer,after.answer);
      assert.notDeepEqual(before.write.payload,after.write.payload);
      for (const side of [before,after]) checkInserted(machine,row,side);
    }
  }
  assert.equal(r.explored.continuations.pairs,6);
  assert.equal(r.explored.continuations.replays,12);
  assert.equal(r.explored.startVariations.pairs,6);
  for (const k of ["decisions","assignments","replays"])
    assert.ok(r.explored.continuations[k]+r.explored.startVariations[k]<=r.bounds[k]);
  for (const row of r.rows) {
    const pair=checkContinuation(machine,row);
    assert.equal(pair.samePrefix,true);
    assert.ok(row.fields.every(f=>f.status!=="open"));
    assert.ok(row.pairs.length<=r.bounds.pairs);
    const variation=checkStart(machine,row);
    assert.deepEqual(variation.changed,["order"]);
    assert.deepEqual(variation.before.inputs.slice(1),variation.after.inputs.slice(1));
    assert.equal(row.fields.find(f=>f.name==="order").determinedBy,"sameStart");
  }
  assert.match(text,/Identical inputs through Press\.quote\./);
});

// Independently drive the public store from the reported caller inputs
// and answers. A Busy answer here requires a new round with two offers.
function checkInserted(machine,row,{inputs,anchor,request,answer,write,others}) {
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"check",nowMs:()=>now});
  try {
    const id="sample",calls=new Map();
    const saved=db.db.prepare("SELECT status,payload_json FROM outbox WHERE instance_id=? AND attempt_id=?");
    function claim() {
      for (const c of db.claimPendingOutbox(id,now,machine.protocol.command))
        calls.set(c.attemptId,{...c,atMs:now});
    }
    assert.deepEqual(inputs[anchor].event,answer);
    assert.equal(answer.kind,row.event);
    const reset=inputs.some(x=>x.event?.kind==="Revise");
    if (request) {
      assert.ok(answer.kind.endsWith("::Busy") && reset);
      assert.equal(inputs[anchor+1].event.kind,"Revise");
      assert.equal(request.attemptId,answer.attemptId);
    }
    db.createInstance(machine,id,inputs[0].init);
    const offers=[];
    for (const {atMs,event} of inputs.slice(1)) {
      if (event.attemptId) claim();
      now=atMs;
      if (event.attemptId) {
        const c=calls.get(event.attemptId);
        assert.equal(event.kind.split("::")[0],c.kind);
        assert.equal(event.claimGen,c.claimGen);
        if (event.kind.endsWith("::Offered")) {
          assert.deepEqual(c.payload,{press:event.payload.press,run:event.payload.run});
          offers.push(event.payload);
        }
      } else if (event.timerId) {
        const [timer]=db.findDueTimers(id,now);
        assert.deepEqual([timer.name,timer.timerId,timer.dueAtMs],["Select",reset?2:1,10000]);
        assert.equal(event.timerId,timer.timerId);
        assert.equal(saved.get(id,write.attemptId),undefined);
      }
      const step=db.dispatchEvent(machine,id,event);
      assert.ok(step.accepted && !step.duplicate && !step.deferred);
      if (event.kind==="Revise") {
        for (const n of [1,2])
          assert.equal(saved.get(id,n).status,n===request?.attemptId?"Settled":"Cancelled");
      }
    }
    claim();
    assert.equal(offers.length,2);
    const [quote]=offers.sort((a,b)=>a.cents-b.cents || a.ready-b.ready || (a.press==="Pier"?-1:1));
    assert.equal(write.attemptId,reset?5:3);
    assert.deepEqual(write.payload,{order:inputs[0].init.order,quote});
    for (const c of [request,write,...others].filter(Boolean)) {
      assert.deepEqual(calls.get(c.attemptId),c);
      assert.deepEqual(JSON.parse(saved.get(id,c.attemptId).payload_json),c.payload);
    }
    assert.equal(saved.get(id,write.attemptId).status,"Dispatched");
  } finally { db.close(); }
}

const guarded=`module Beacon
version 1
type Pair { level: Nat, code: String }
external Gate {
  send unlock(text: String, timeout: Duration) -> Answer(String) | TimedOut | UncertainCrash
}
event { SetLevel { n: Nat } SetCode { s: String } Touch }
states v1 { Setting(Pair) Checking terminal Seen(String) terminal Failed }
machine Beacon(mark: String) uses Gate {
  init() => enter Setting(Pair { level: 0, code: "" })
  state Setting(pair) after 7s => Open {
    on Touch => stay Setting(pair)
    on SetLevel(x) => stay Setting(pair with { level: x.n })
    on SetCode(x) => stay Setting(pair with { code: x.s })
    on Open => if pair.level == 712081 && pair.code == "midnight" {
      send Gate.unlock(mark, timeout: 2s)
      enter Checking
    } else { enter Failed }
  }
  state Checking {
    on Touch => stay Checking
    ignore SetLevel, SetCode
    on Gate.unlock::Answer(reply) => enter Seen(reply)
    on Gate.unlock::{TimedOut | UncertainCrash} => enter Failed
  }
}
view v1 -> String {
  Setting | Checking => "Looking"
  Seen(s) => "Reply " + s
  Failed => "Unavailable"
}
contract { enforce active on Gate.unlock(text) => text != "refused" }`;
const find=(r,event)=>r.rows.find(x=>x.event===event);
const check=(file,rules)=>exchanges(gamma,file,undefined,undefined,{remoteRules:rules});

// Recompute the outer stamp to exercise the new execution, independent
// of simple stale-report rejection. The remote proofs describe the last
// reply. They are never evidence for the prefix's exchange.
function change(rules,edit) {
  const {evidence,...report}=structuredClone(rules);
  for (const r of report.rows) for (const e of r.examples) edit(e);
  report.evidence=hash(JSON.stringify(report));
  assert.equal(checkedRemoteRules(report,rules.digest).length,rules.rows.length);
  return report;
}

test("a delayed answer supplies only candidate inputs and leaves an existing pair intact",async t=>{
  const {file}=fixture(t,guarded);
  const rules=await remoteRules(gamma,file);
  const base=await check(file);
  assert.match(find(base,"SetLevel").reason,/No matching write/);
  assert.ok(find(base,"SetCode").pairs);
  const delayed=change(rules,e=>{
    e.inputs.splice(-1,0,{atMs:7000,event:{kind:"Touch"}});
    e.source.payload.text="fabricated";
  });
  const r=await check(file,delayed);
  assert.equal(r.status,"analyzed",r.error);
  assert.deepEqual(find(r,"SetCode"),find(base,"SetCode"));
  const row=find(r,"SetLevel");
  assert.equal(row.fields[0].status,"varies");
  for (const {before,after} of row.pairs) for (const x of [before,after]) {
    assert.equal(x.inputs.at(-1).event.kind,"Open");
    assert.equal(x.inputs[x.anchor].event.payload.n,712081);
    assert.equal(x.write.payload.text,x.inputs[0].init.mark);
    assert.notEqual(x.write.payload.text,"fabricated");
    assert.equal(x.write.attemptId,1);
  }
});

test("stale builds, invented attempt numbers and runtime refusals cannot fill a missing row",async t=>{
  const {file}=fixture(t,guarded), rules=await remoteRules(gamma,file);
  const changed=change(rules,e=>{
    e.source.attemptId=2;
    e.inputs.at(-1).event.attemptId=2;
    e.schedule.nextAttemptId=3;
    for (const b of e.reboots) b.attemptId=2;
  });
  const blocked=change(rules,e=>e.inputs[0].init.mark="refused");
  for (const hint of [{...rules,digest:"older"},{...rules,evidence:"stale"},changed,blocked]) {
    const r=await check(file,hint), row=find(r,"SetLevel");
    assert.equal(r.status,"analyzed",r.error);
    assert.ok(!row.example && !row.pairs && row.fields.every(f=>f.status==="open"));
    assert.equal(r.explored.replyPrefixes?.replays??0,0);
    if (hint===blocked) assert.ok(r.explored.replyPrefixes.guarded>0);
    if (hint===changed) assert.ok(r.explored.replyPrefixes.decisions>0);
  }
});

test("the target adapter and SQLite row must still agree on the independently replayed write",async t=>{
  const {file}=fixture(t,two), rules=await remoteRules(gamma,file);
  assert.equal((await check(file)).status,"no-replay");
  const proto=SqliteGammaStore.prototype, claim=proto.claimPendingOutbox;
  for (const target of ["store","adapter"]) {
    let changed=0;
    t.mock.method(proto,"claimPendingOutbox",function(...args){
      const rows=claim.apply(this,args);
      for (const row of rows) if (row.kind==="Press.book") {
        if (target==="store") this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=?").run(row.attemptId);
        else row.payload.quote.ticket+="!";
        changed++;
      }
      return rows;
    });
    const r=await check(file,rules);
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(r.status,"unverified",r.error);
    assert.match(r.error,/Different saved or dispatched/);
    assert.ok(r.rows.every(row=>!row.example && !row.pairs));
  }
});

test("a refused quote needs a fresh pair of calls, even under different names",async t=>{
  const renamed=two.replaceAll("Press","Studio").replaceAll("Busy","Full").replaceAll("Revise","Replace");
  const full="Studio.quote.pier::Full";
  const inspect=async source=>{
    const {file}=fixture(t,source);
    const r=await check(file,await remoteRules(gamma,file));
    assert.equal(r.status,"analyzed",r.error);
    return find(r,full);
  };
  assert.ok((await inspect(renamed)).pairs);
  // Entry cancels both original attempts, and this edit removes one
  // reissue. Neither an invented attempt nor the retired one can help.
  const noRetry=renamed.replace('send Studio.quote.pier("Pier", change.run, timeout: 12s)',"");
  assert.notEqual(noRetry,renamed);
  const row=await inspect(noRetry);
  assert.ok(!row.example && !row.pairs);
});

test("changed intermediate claims, stored rows or the final adapter invalidate inserted paths",async t=>{
  const {file}=fixture(t,two), rules=await remoteRules(gamma,file);
  const proto=SqliteGammaStore.prototype, claim=proto.claimPendingOutbox;
  for (const edit of ["intermediate","stored","target"]) {
    let changed=0;
    t.mock.method(proto,"claimPendingOutbox",function(...args){
      const rows=claim.apply(this,args);
      for (const c of rows) if (c.attemptId===(edit==="target"?5:3) && c.readonly===(edit!=="target")) {
        if (edit==="stored") this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=?").run(c.attemptId);
        else c.timeoutMs++;
        changed++;
      }
      return rows;
    });
    const r=await check(file,rules);
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(r.status,"unverified",r.error);
    assert.match(r.error,/Different saved or dispatched/);
    const row=find(r,"Revise");
    assert.ok(!row.example && !row.pairs);
  }
});
