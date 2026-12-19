import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { prove,queries,verifyInvariants } from "../../compiler/bin/core/proof.mjs";
import { product,eq,not } from "../../compiler/bin/core/graph.mjs";
import { and,or } from "../../compiler/bin/model/induction-logic.mjs";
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
    assert.equal(site.status,"refuted");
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

function concurrent(numbers) {
  const send = n=>`    send Service.echo(${n}, timeout: 1s)`;
  return source.replace(send(1),numbers.map(send).join("\n"));
}

test("reply admission keeps every live value through four outstanding calls",async t=>{
  for (const values of [[17,23],[3,3,3],[4,3,2,1]]) {
    const {u,report,site} = await run(t,concurrent(values));
    assert.equal(report.status,"met");
    assert.equal(site.status,"proved");
    assert.equal(u.delivery[0].width,values.length);
    assert.equal(u.questions.find(q=>q.label === "repeat_number").status,"open");
  }
  const bad = await run(t,concurrent([4,3,2,0]));
  assert.equal(bad.site.status,"refuted");
  assert.equal(bad.site.executions[0].error.name,"ArithmeticError");
  // A fifth request can still be chosen even though we retain four.
  const more = await run(t,concurrent([1,2,3,4,0]));
  assert.equal(more.u.delivery[0].width,4);
  assert.equal(more.site.status,"refuted");
  assert.throws(()=>more.dispatch(more.claims[4],0),ArithmeticError);
});

test("the argument used to admit the first reply must be the one retired",async t=>{
  const program = concurrent([1,2])
    .replace("Ready terminal","Ready(Int) terminal")
    .replace("enter Ready","enter Ready(0)").replace("state Ready","state Ready(first)")
    .replace("enter Done(100 / n)","{ if first == 0 { stay Ready(n) } else { enter Done(100 / (n - first)) } }")
    .replace("stay Ready\n","stay Ready(first)\n");
  for (const [i,j] of [[0,1],[1,0]]) {
    const {report,site,dispatch,claims,store} = await run(t,program);
    assert.equal(report.status,"met");
    assert.equal(site.status,"proved");
    assert.equal(dispatch(claims[i],i+1).state.value,i+1);
    assert.ok(store.ownsClaim(claims[j]));
    assert.throws(()=>dispatch(claims[j],i+1),ContractError);
    assert.equal(dispatch(claims[j],j+1).state.value,100/(j-i));
  }
  for (const code of [program.replace("echo(2,","echo(1,"),program.replace("answer == sent","answer <= sent")]) {
    const {site,u} = await run(t,code);
    assert.equal(site.status,"refuted");
    const [failure] = site.executions;
    assert.equal(failure.error.name,"ArithmeticError");
    assert.equal(failure.decision,3);
    assert.deepEqual(u.traces[failure.trace].events,["init","Service.echo::Read","Service.echo::Read"]);
  }
});

test("compare every possible removal and replacement against array deletion",t=>{
  const source = concurrent([1,2,3,4]).replace("enter Done(100 / n)",
    "{ send Service.echo(81, timeout: 1s) stay Ready }");
  const {file} = fixture(t,source);
  const {header,steps,registers} = product(load(gamma,file).graph);
  const slots = registers.filter(k=>k.startsWith("@request/"));
  const count = "@pending/Service.echo";
  assert.equal(slots.length,4);
  const jobs = [], expected = [];
  function check(term,result) {
    jobs.push({id:"choice/"+jobs.length,term});
    expected.push(result);
  }
  function match(values,items) {
    const keys = [count,...slots];
    return and([items.length,...items.slice(0,slots.length)].map((n,i)=>eq(values[keys[i]],n)));
  }
  for (const {h,guard,pre,post} of steps.filter(s=>s.h.event)) {
    const replace = h.event === "Service.echo::Read";
    for (let size=0;size<=6;size++) {
      const queue = Array.from({length:size},(_,i)=>17+i);
      const given = and([guard,match(pre,queue)]);
      const options = queue.map((n,i)=>{
        const after = queue.toSpliced(i,1);
        if (replace) after.push(81);
        const outcome = and([replace ? eq(pre.input,n) : "true",match(post,after)]);
        check(and([given,outcome]),"sat");
        return outcome;
      });
      // Beyond four we need inclusion only. An unknown suffix may
      // supply more replies, but it cannot make a legal move disappear.
      if (size <= slots.length) check(and([given,not(or(options))]),"unsat");
    }
  }
  assert.deepEqual(queries(header,jobs).answers,expected);
});

test("a fact common to every issue can justify calculation safety for an unbounded population",async t=>{
  const program = `module Reply
version 1
type Positive = Int where self > 0
event { Ask { number: Positive } }
external Service { send readonly echo(number: Int, timeout: Duration) -> Read(Int) | TimedOut }
states v1 { Ready terminal Done(Int) }
machine Reply() uses Service {
  init() => enter Ready
  state Ready {
    on Ask(a) => { send Service.echo(a.number, timeout: 1s) stay Ready }
    on Service.echo::Read(n) => enter Done(100 / n)
    on Service.echo::TimedOut => stay Ready
  }
}
contract {
  enforce repeat_number on Service.echo::Read(sent, answer) => answer == sent
}`;
  const {file} = fixture(t,program);
  const check = code=>review(gamma,code,{required:["calculations"]});
  const report = await check(file);
  assert.equal(report.status,"met");
  const [u] = report.subjects;
  const fact = "@all/Service.echo/request.number != 0";
  assert.ok(u.delivery[0].universalCandidates.includes(fact));
  assert.ok(u.facts.find(s=>s.tag === "Ready").facts.some(q=>q.a === fact && q.b));
  // The independently checked schedule must still refuse an unbounded
  // population, even when the value proof succeeds.
  const finite = await review(gamma,file,{temporal:true,required:["calculations"]});
  assert.equal(finite.status,"unverified");
  assert.ok(finite.failures.some(f=>f.id === "temporal" && f.reason.includes("concurrent operation")));
  const {bindings:{replyMachine}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"b",nowMs:()=>0});
  t.after(()=>store.close());
  const r = createRunner(replyMachine,store,{});
  r.create("2",{});
  for (let number=1;number<=25;number++) r.dispatch("2",{kind:"Ask",payload:{number}});
  const claims = store.claimPendingOutbox("2",0);
  assert.equal(claims.length,25);
  const last = claims.at(-1);
  const answer = payload=>r.dispatch("2",{kind:"Service.echo::Read",claimGen:last.claimGen,
    attemptId:last.attemptId,payload});
  assert.throws(()=>answer(1),ContractError);
  assert.equal(answer(25).state.value,4);
  for (const edit of [program.replace("self > 0","self >= 0"),program.replace("answer == sent","answer <= sent")]) {
    const candidate = fixture(t,edit);
    const bad = await check(candidate.file);
    assert.equal(bad.status,"unverified");
    if (edit.includes("self >= 0")) {
      // A guessed common fact must pass the same induction check.
      const {graph} = load(gamma,candidate.file);
      const states = structuredClone(prove(graph).model.states);
      const ready = states.get("Ready").facts;
      assert.ok(!ready.some(q=>q.a === fact));
      ready.push({a:fact,op:"==",b:true});
      assert.throws(()=>verifyInvariants(graph,{},states),/Uncertified induction/);
    }
    const site = bad.subjects[0].questions.find(q=>q.event === "Service.echo::Read");
    assert.equal(site.status,"refuted");
    assert.equal(site.executions[0].error.name,"ArithmeticError");
  }
});
