import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {exchanges} from "../../compiler/bin/model/exchanges.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const two=readFileSync(new URL("../auto-holdout/dispatch/dispatch.gamma",import.meta.url),"utf8")
  .replace("None => hill","None => None").replace("None => pier","None => None");

test("review reconstructs two exchanges before the same scheduled write",t=>{
  const {file,dir}=fixture(t,two), out=join(dir,"proofs");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:120000});
  const {evidence:{currentExchanges:r}}=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed",r.error);
  assert.doesNotMatch(text,/No matching write confirmed/);
  assert.ok(r.explored.replyPrefixes.decisions<=r.bounds.decisions);
  assert.equal(r.explored.replyPrefixes.replays,2);
  const witnesses=r.rows.filter(row=>row.example || row.pairs);
  assert.deepEqual(witnesses.map(row=>row.event).sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
  for (const row of witnesses) {
    assert.ok(text.includes(row.event+" in Collecting → Press.book · later"));
    assert.equal(row.fields.find(x=>x.name==="order").determinedBy,"sameStart");
    const sides=row.example?[row.example]:row.pairs.flatMap(p=>[p.before,p.after]);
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
});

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
