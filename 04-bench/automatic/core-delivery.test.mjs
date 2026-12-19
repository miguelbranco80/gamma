import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { ArithmeticError,ContractError,SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { gamma,fixture } from "./choice-cases.mjs";

const source = `module Reply
version 1
external Service { send readonly echo(number: Int, timeout: Duration) -> Read(Int) | TimedOut }
states v1 { Ready terminal Done(Int) }
machine Reply() uses Service {
  init() => {
    send Service.echo(1, timeout: 1s)
    enter Ready
  }
  state Ready {
    on Service.echo::Read(n) => enter Done(100 / n)
    on Service.echo::TimedOut => stay Ready
  }
}
contract {
  enforce repeat_number on Service.echo::Read(sent, answer) => answer == sent
}`;

async function run(t,code) {
  const {file} = fixture(t,code);
  const report = await review(gamma,file,{required:["calculations"]});
  const [u] = report.subjects;
  const site = u.questions.find(q=>q.event === "Service.echo::Read");
  const {bindings:{replyMachine:machine}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"a",nowMs:()=>0});
  t.after(()=>store.close());
  const r = createRunner(machine,store,{});
  r.create("1",{});
  const claims = store.claimPendingOutbox("1",0);
  const dispatch = (c,payload)=>r.dispatch("1",{
    kind:c.kind+(payload == null ? "::TimedOut" : "::Read"),attemptId:c.attemptId,claimGen:c.claimGen,payload
  });
  return {u,site,report,store,claims,dispatch};
}

test("the reply domain uses the persisted subject yet the service rule stays independent",async t=>{
  const {u,site,report,store,claims:[one],dispatch} = await run(t,source);
  assert.equal(report.status,"met");
  assert.equal(site.status,"proved");
  assert.equal(u.questions.find(q=>q.label === "repeat_number").status,"open");
  assert.throws(()=>dispatch(one,0),ContractError);
  assert.ok(store.ownsClaim(one));
  assert.deepEqual(dispatch(one,1).state,{tag:"Done",value:100});
  for (const code of [source.replace("echo(1,","echo(0,"),source.replace("answer == sent","answer <= sent")]) {
    const bad = await run(t,code);
    assert.equal(bad.site.status,"refuted");
    assert.equal(bad.site.executions[0].error.name,"ArithmeticError");
    assert.throws(()=>bad.dispatch(bad.claims[0],0),ArithmeticError);
    assert.ok(bad.store.ownsClaim(bad.claims[0]));
  }
});

test("retiring one of two siblings does not establish which request survived",async t=>{
  for (const order of [[0,1],[1,0]]) {
    const {site,store,claims,dispatch} = await run(t,
      source.replace("    enter Ready","    send Service.echo(0, timeout: 1s)\n    enter Ready"));
    assert.ok(["possible","refuted"].includes(site.status));
    assert.equal(claims.length,2);
    const [first,last] = order.map(i=>claims[i]);
    dispatch(first);
    assert.ok(store.ownsClaim(last));
    if (last.payload.number === 0) assert.throws(()=>dispatch(last,0),ArithmeticError);
    else {
      assert.throws(()=>dispatch(last,0),ContractError);
      assert.equal(dispatch(last,1).state.value,100);
    }
  }
});

test("a correctly addressed edit can still carry an inconsistent decision",async()=>{
  const path = name=>join(import.meta.dirname,"../exp5-publish",name+".gamma");
  const required = ["peer/send/Catalog.publish/original_edit","caller/Catalog.publish/own_revision",
    "worker/Catalog.publish/answered_edit","caller/Catalog.publish/decision_matches"];
  const report = await review(gamma,path("indexer"),{peer:path("publish"),required});
  assert.equal(report.status,"unverified");
  assert.deepEqual(report.failures.map(f=>f.id),[required[3]]);
  const [worker,task] = report.subjects;
  assert.equal(task.questions.find(q=>q.id === required[0].slice(5)).status,"proved");
  for (const id of required.slice(1,3)) assert.equal(worker.questions.find(q=>q.id === id).status,"proved");
  const decision = worker.questions.find(q=>q.id === required[3]);
  assert.equal(decision.status,"refuted");
  const veto = worker.traces[decision.executions[0].trace];
  assert.equal(veto.refused,"decision_matches");
  assert.ok(veto.reopened);
  assert.ok(veto.waiting > 0);
});
