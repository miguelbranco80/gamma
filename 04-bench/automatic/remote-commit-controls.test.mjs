import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {commitProof} from "../../compiler/bin/model/remote-commit-proof.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=`module Parcel version 1
event { Authorize(Int) }
external Shop {
  send readonly check(order: String, timeout: Duration) -> Ready | TimedOut
  send readonly note(n: Int, timeout: Duration) -> Done | TimedOut
  send readonly receipt(n: Int, timeout: Duration) -> Done | TimedOut
}
states v1 { Initial Waiting Active(Int) terminal Closed }
machine Parcel(order: String) uses Shop {
  init() => { send Shop.check(order, timeout: 1s) enter Initial }
  state Initial {
    defer Authorize
    on Shop.check::Ready => { send Shop.note(2, timeout: 5s) enter Waiting }
    on Shop.check::TimedOut => enter Closed
  }
  state Waiting after 1h => End {
    on Authorize(n) => if n <= 0 { stay Waiting } else {
      send Shop.receipt(n, timeout: 3s)
      enter Active(n)
    }
    on Shop.note::{Done | TimedOut} | End => enter Closed
  }
  state Active(n) after 2h => Finish {
    ignore Authorize
    on Shop.receipt::{Done | TimedOut} | Finish => enter Closed
  }
}`;
const ready="Shop.check::Ready";

async function inspect(t,text) {
  const {file}=fixture(t,text);
  const report=await remoteRules(gamma,file);
  assert.equal(report.status,"analyzed",report.error);
  const row=checkedRemoteRules(report,report.digest).find(r=>r.event===ready);
  assert.ok(row,JSON.stringify(report.rows[0]));
  return {row,digest:report.digest};
}

test("entry can cancel a reply's new work, replace its timer and issue two requests at once",async t=>{
  const text=source.replace("enter Active(n)","send Shop.receipt(17, timeout: 4s) enter Active(n)");
  const {row,digest}=await inspect(t,text);
  const {proof,graph,extended:[trial]}=row.commit;
  assert.equal(row.commit.status,"proved",row.commit.reason);
  const {order,alarms}=trial.batch;
  assert.deepEqual(order.map(x=>x.queued),[[2],[3,4],[],[],[]]);
  assert.deepEqual(alarms.map(a=>[a.name,a.status]),[["End","Cancelled"],["Finish","Active"]]);
  assert.deepEqual(trial.outbox.slice(1).map(q=>[q.kind,q.status,q.payload.n]),
    [["Shop.note","Cancelled",2],["Shop.receipt","Pending",order[1].input.payload],["Shop.receipt","Pending",17]]);
  assert.equal(graph[0].routes.find(r=>r.entered).requests.length,2);
  const visible=remoteBranches(ready,row).join("\n");
  assert.match(visible,/End cancelled · Finish active/);
  assert.match(visible,/reply's Shop.note cancelled/);
  // A superficially similar transition system that also sends on a
  // stay fails an induction step, even without any counterexample run.
  const changed=structuredClone(graph);
  changed[0].routes.find(r=>!r.entered).requests.push({operation:"Shop.note",kind:"read",line:17});
  const {script,expected}=commitProof(digest,row.claim,changed);
  assert.deepEqual(proof.expected,expected);
  const result=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
  assert.ok(result.some((x,i)=>x==="sat" && expected[i]==="unsat"));
});

for (const [name,before,after,reason] of [
  ["request on stay","stay Waiting","send Shop.note(77, timeout: 7s) stay Waiting",/induction did not hold/],
  ["self entry","stay Waiting","enter Waiting",/another handler or entry/i],
  ["new destination handler","ignore Authorize","on Authorize(x) => stay Active(x)",/another handler or entry/i]
]) test("unsupported final effect preserves the checked reply decision · "+name,async t=>{
  const {row}=await inspect(t,source.replace(before,after));
  assert.equal(row.status,"proved");
  assert.equal(row.buffered.length,2);
  assert.equal(row.commit.status,"open");
  assert.match(row.commit.reason,reason);
  assert.equal(row.commit.proof,undefined);
  assert.doesNotMatch(remoteBranches(ready,row).join("\n"),/for any number/);
});

// Each defect is dormant on ordinary histories and on both two-caller
// histories. It is visible only when the longer suffix is exercised.
for (const [name,sql] of [
  ["duplicate effect","UPDATE outbox SET status='Pending' WHERE status='Cancelled'"],
  ["wrong issuer","UPDATE outbox SET payload_json=json_set(payload_json,'$.n',880) WHERE status='Pending'"],
  ["lost alarm","DELETE FROM timers WHERE status='Cancelled'"],
  ["wrong owner","UPDATE outbox SET instance_id='other' WHERE status='Pending'"],
  ["skip ignored validation"]
]) test("a four-caller host mismatch invalidates the evidence · "+name,async t=>{
  const {file}=fixture(t,source), proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
  let induced=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,e,...args) {
    if (e.kind!==ready || this.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n!==4)
      return dispatch.call(this,m,id,e,...args);
    const protocol={...m.protocol};
    if (!sql) protocol.decision=(...xs)=>{
      if (!xs[1].entered && xs[1].nextState.tag==="Active") { induced++; return; }
      return m.protocol.decision(...xs);
    };
    const answer=dispatch.call(this,{...m,protocol},id,e,...args);
    if (sql) induced+=this.db.prepare(sql).run().changes;
    return answer;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(induced);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});
