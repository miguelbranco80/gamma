import assert from "node:assert/strict";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {requestLifecycle} from "../../compiler/bin/core/world.mjs";
import {freshDomain} from "../../compiler/bin/model/remote-domain.mjs";
import {remoteLines} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const pair=`module Pair
version 1
external Map { send readonly tile(ref: String, timeout: Duration) -> Here | TimedOut }
states v1 { Loading(Bool) terminal Full terminal Empty }
machine Pair uses Map {
  init() => {
    send Map.tile("east", timeout: 1s)
    send Map.tile("west", timeout: 2s)
    enter Loading(false)
  }
  state Loading(again) {
    on Map.tile::Here => if again { enter Full } else { enter Loading(true) }
    on Map.tile::TimedOut => enter Empty
  }
}
view v1 -> String { Loading => "waiting" Full => "done" Empty => "failed" }`;

const lanes=`module Pair
version 1
external Map { send readonly tile(ref: String, timeout: Duration) -> Here(String) | TimedOut lanes(left, right) }
states v1 { Loading(Option<String>) terminal Full terminal Empty }
machine Pair uses Map {
  init() => {
    send Map.tile.left("east", timeout: 1s)
    send Map.tile.right("west", timeout: 2s)
    enter Loading(None)
  }
  state Loading(first) {
    on Map.tile.left::Here(tile) => match first {
      None => enter Loading(Some(tile))
      Some(w) => enter Full
    }
    on Map.tile.right::Here(tile) => match first {
      None => stay Loading(Some(tile))
      Some(e) => enter Full
    }
    on Map.tile.left::TimedOut => enter Empty
    on Map.tile.right::TimedOut => enter Empty
  }
}
view v1 -> String { Loading => "waiting" Full => "done" Empty => "failed" }`;

async function inspect(t,source,event) {
  const {file,dir}=fixture(t,source), p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,plan.digest,dir)));
  const row=checkedRemoteRules(report,plan.digest).find(r=>r.event===event);
  assert.ok(row,JSON.stringify(report.rows?.find(r=>r.event===event)??report.error));
  const h=plan.handlers.find(k=>k.event===event);
  if (row.claim.excluded) {
    rerunProof(row,dir,["sat","unsat","sat","unsat","unsat"]);
    assert.throws(()=>proveCases(plan,h,row.claim.cells),/Incomplete/);
    const read=await readSafety(gamma,file,plan.digest);
    const result=countReplies(plan,p,{remoteRules:report,readSafety:read});
    assert.equal(result.answers.find(a=>a.event===event).method,"composed");
    assert.deepEqual(result.commits.values.find(a=>a.event===event).cases.map(c=>c.state),["Loading"]);
  }
  return {plan,h,row,m:p.machine,lines:remoteLines(report,plan.digest).join("\n")};
}

// Dispatch both replies to the very same claims in a separate store.
// Re-entry must cancel the other row even if its worker already started.
function deliver(m,reverse=false) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"pair",nowMs:()=>12});
  try {
    db.createInstance(m,"id",{});
    const claims=db.claimPendingOutbox("id",12,m.protocol.command);
    assert.deepEqual(claims.map(c=>c.payload.ref),["east","west"]);
    if (reverse) claims.reverse();
    const [first,second]=claims.map(({kind,attemptId,claimGen,payload})=>
      db.dispatchEvent(m,"id",{kind:kind+"::Here",attemptId,claimGen,...kind!=="Map.tile" && {payload:payload.ref}}));
    assert.ok(first.accepted);
    return [second.accepted,second.state.tag,
      ...db.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(q=>q.status)];
  } finally { db.close(); }
}

test("re-entry cancels duplicate attempts, a stay leaves the sibling eligible",async t=>{
  const event="Map.tile::Here", {row,m,lines}=await inspect(t,pair,event);
  assert.deepEqual(row.claim.fresh.pending,[{field:"saved",value:false,single:false}]);
  assert.deepEqual(row.claim.excluded.map(x=>x.index),[0]);
  assert.match(lines,/matching reply requires saved = false/);
  assert.deepEqual(deliver(m),[false,"Loading","Settled","Cancelled"]);
  assert.deepEqual(deliver(m,true),[false,"Loading","Cancelled","Settled"]);
  const changed=await inspect(t,pair.replace("enter Loading(true)","stay Loading(true)"),event);
  assert.equal(changed.row.claim.fresh,undefined);
  // A *new compilation* with exactly one request can still use
  // uniqueness. The two-call version above cannot take that shortcut.
  const alone=pair.replace("enter Loading(true)","stay Loading(true)")
    .replace('send Map.tile("west", timeout: 2s)',"");
  const single=await inspect(t,alone,event);
  assert.deepEqual(single.row.claim.fresh.pending,[{field:"saved",value:false,single:true}]);
  assert.deepEqual(changed.row.examples.map(e=>e.state.tag),["Full","Loading"]);
  assert.deepEqual(deliver(changed.m),[true,"Full","Settled","Settled"]);
});

test("a reply can retire the last attempt for its lane, provided uniqueness is proved",async t=>{
  const {plan,h,row,m,lines}=await inspect(t,lanes,"Map.tile.right::Here");
  assert.deepEqual(row.claim.fresh.pending,[{field:"saved.#isSome",value:false,single:true}]);
  assert.match(lines,/matching reply requires saved is absent/);
  assert.deepEqual(deliver(m),[false,"Loading","Settled","Cancelled"]);
  assert.deepEqual(deliver(m,true),[true,"Full","Settled","Settled"]);
  // A projection with a delayed arm must not consume a newer
  // generation or exclude an outcome on the strength of a live flag.
  const delayed=structuredClone(plan);
  delayed.replySchema.deferred.push(["Loading","Map.tile.right::TimedOut",1]);
  assert.equal(requestLifecycle(delayed).retiring(h),undefined);
  assert.equal(requestLifecycle(delayed).retiring({event:"Map.tile.left::Here"}),"Map.tile.left");
  const init=plan.handlers.find(k=>k.from===null);
  init.routes[0].sends.push(init.routes[0].sends[1]);
  assert.throws(()=>freshDomain(plan,h,{bytes:2<<20}),/changed effects or terms/);
});

test("restoring a cancelled sibling in the store contradicts the committed example",async t=>{
  const {file}=fixture(t,pair), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (args[2].kind==="Map.tile::Here")
      changed+=this.db.prepare("UPDATE outbox SET status='Dispatched' WHERE status='Cancelled'").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});
