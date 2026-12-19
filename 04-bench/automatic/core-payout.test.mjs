import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { load } from "../../compiler/bin/core/load.mjs";
import { policy, sent } from "../../compiler/bin/core/policy.mjs";
import { issueObservation, issues, together } from "../../compiler/bin/core/observe.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { questions, solve } from "../../compiler/bin/core/questions.mjs";
import { budget, executable, matches, observation, replay } from "../../compiler/bin/core/replay.mjs";
import { afterPump,firstPublication } from "../../compiler/bin/core/history.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp2-payout");
const payout = join(app,"payout.gamma"), owner = join(app,"payout.policy");
const op = "Bank.bank_payout";

function edit(t,old,value) {
  const source = readFileSync(payout,"utf8");
  assert.equal(source.split(old).length,2);
  const { dir,file } = fixture(t,source.replace(old,value));
  copyFileSync(join(app,"approval.gamma"),join(dir,"approval.gamma"));
  return file;
}

async function check(file) {
  const { graph,declarations } = load(gamma,file,owner);
  const obs = policy(graph,declarations);
  const { model, proof } = prove(graph,obs);
  assert.equal(proof.expected.length,graph.edges.length);
  const qs = questions(model,obs.questions(model));
  const { rows } = solve(model,qs);
  const p = await executable(gamma,file,graph.plan);
  async function execute(label) {
    const q = qs.find(q=>q.label === label);
    const result = await replay(p,model,q,x=>matches(p,q,x),{...budget,cuts:true});
    assert.ok(result.observed,JSON.stringify({label,...result}));
    return { actual:result.observed, answer:observation(p,q,result.observed), q };
  }
  return { model,p,rows,execute,status:label=>rows.find(r=>r.label === label).status };
}

test("prove the ceiling and reach each of the owner's five witnesses in a reopened store",async () => {
  const { model,p,rows,execute } = await check(payout);
  const safety = rows.filter(q=>q.kind === "invariant");
  assert.equal(safety.length,12);
  for (const q of safety) assert.equal(q.status,"proved",q.label);
  assert.equal(rows.filter(q=>q.kind === "liveness" && q.status === "open").length,4);
  for (const tag of ["Paying","Reconciling","RetryWait"]) {
    const state = model.states.get(tag);
    assert.ok(state.facts.some(f=>f.a === sent(op) && f.op === "==" && f.b === "saved.attempts" && !f.shift));
    if (tag === "RetryWait") assert.ok(state.facts.some(f=>f.a === sent(op) && f.op === "<=" && f.b === 4));
  }
  const witnesses = rows.filter(q=>q.kind === "witness");
  assert.equal(witnesses.length,5);
  for (const { label,status } of witnesses) {
    assert.equal(status,"possible");
    const { actual,answer,q } = await execute(label);
    assert.equal(answer.holds,true);
    assert.ok(actual.reopened);
    if (label === "retry_after_crash") assert.ok(actual.reboots.some(x=>x.kind === op));
    if (label === "fifth_payment_request") {
      const writes = actual.commands.filter(c=>c.kind === op);
      assert.equal(writes.length,5);
      assert.equal(new Set(writes.map(c=>c.attemptId)).size,5);
      assert.equal(new Set(writes.map(c=>c.payload.key)).size,1);
      assert.equal(new Set(writes.map(c=>c.safeUntilMs)).size,1);
      // Keep the checkpoint but remove a real issue. The claim must fail.
      const shortened = { ...actual,commands:actual.commands.filter(c=>c!==writes[0]) };
      assert.equal(matches(p,q,shortened),false);
    }
  }
});

test("a reset counter cannot hide the sixth committed command",async t => {
  const { status,execute,p } = await check(edit(t,"p.attempts + 1","1"));
  assert.equal(status("payment_limit"),"possible");
  const { actual,answer,q } = await execute("payment_limit");
  assert.equal(answer.holds,false);
  assert.ok(answer.atoms[0].observed >= 6);
  // A longer witness can end after a reply. Read the exact publication
  // which first exceeds the owner limit, even if a later state lost the counter.
  const sixth = actual.checkpoints.find(c=>c.commands.filter(d=>d.kind === op).length === 6);
  assert.equal(sixth.current.state.tag,"Paying");
  assert.equal(sixth.current.state.value.attempts,1);
  const first = firstPublication(p,q,actual);
  assert.equal(first.atoms[0].observed,6);
  assert.equal(first.decision,actual.checkpoints.indexOf(sixth)+1);
  assert.deepEqual([first.from,first.event,first.state],["RetryWait","RetryNow","Paying"]);
  const fifth = firstPublication(p,{quantifier:"some",term:["sent",op,"==",5]},actual);
  assert.ok(fifth.decision < first.decision);
  assert.equal(fifth.atoms[0].observed,5);
  assert.ok(actual.commands.filter(c=>c.kind === op).length >= 6);
});

test("dropping retries keeps the proof but excludes the requested fifth issue",async t => {
  const { status } = await check(edit(t,"p.attempts >= 5","p.attempts >= 1"));
  assert.equal(status("payment_limit"),"proved");
  assert.equal(status("fifth_payment_request"),"excluded");
});

const windowMs = 6 * 86400000;

async function monitor(file,field) {
  const { graph,declarations } = load(gamma,file,owner);
  const first = issues(graph,op,windowMs);
  const obs = field ? first : together(first,policy(graph,declarations));
  const { model } = prove(graph,obs);
  const qs = questions(model,obs.questions(model));
  const { rows } = solve(model,qs);
  if (!field) return rows;
  const q = qs.find(x=>x.field === field);
  assert.equal(rows.find(x=>x.id === q.id).status,"possible");
  const p = await executable(gamma,file,graph.plan);
  const result = await replay(p,model,q,o=>issueObservation(q,o)?.holds === false,{...budget,cuts:true});
  assert.ok(result.observed,JSON.stringify(result));
  return { failure:issueObservation(q,result.observed),actual:result.observed,p };
}

test("the first instruction supplies the clock and identity for every later issue",async () => {
  const rows = await monitor(payout);
  for (const field of ["sent.key","sent.token.req","sent.amount","window","before","safeUntil"])
    assert.equal(rows.find(r=>r.field === field).status,"proved",field);
  assert.equal(rows.find(r=>r.field === "repeat").status,"possible");
  assert.equal(rows.find(r=>r.label === "payment_limit").status,"proved");
});

test("a substituted retry key reaches the executable veto without publishing another payment",async t => {
  const file = edit(t,"p.token, amount, p.key,","p.token, amount, req,");
  const {actual,failure,p} = await monitor(file,"sent.key");
  assert.equal(failure.stage,"proposal");
  assert.equal(failure.original,"payout:"+failure.changed);
  assert.equal(failure.occurrence,2);
  assert.equal(failure.decision,actual.history.length);
  assert.equal(firstPublication(p,{quantifier:"some",term:["sent",op,"==",2]},actual),undefined);
  assert.equal(firstPublication(p,{quantifier:"some",term:["sent",op,"==",1]},actual).atoms[0].observed,1);
  assert.equal(actual.rule.name,"authorized_payment");
  assert.equal(actual.history.at(-1).rolledBack,true);
  assert.equal(actual.commands.filter(c=>c.kind === op).length,1);
  assert.equal(actual.timers.at(-1).status,"Active");
});

test("moving the cutoff actually publishes a different instruction",async t => {
  const file = edit(t,"safe_until: p.safe_until)","safe_until: p.safe_until + 1s)");
  const {actual,failure} = await monitor(file,"safeUntil");
  assert.equal(failure.stage,"publication");
  assert.equal(failure.changed-failure.original,1000);
  assert.ok(actual.commands.filter(c=>c.kind === op).length >= 2);
});

test("issuing at equality and expiring before handoff are two commits in one pump",async t => {
  const file = edit(t,"on RetryNow =>\n      if now >=","on RetryNow =>\n      if now >");
  const { actual,failure,p } = await monitor(file,"before");
  assert.equal(failure.stage,"publication");
  assert.equal(failure.at,failure.cutoff);
  assert.equal(actual.state.tag,"Paying");
  assert.equal(actual.followUp.trace[0].event,op+"::Expired");
  assert.equal(actual.followUp.state.tag,"NeedsReconciliation");
  assert.deepEqual(actual.followUp.commands,actual.commands);
  const full = afterPump(actual);
  const end = firstPublication(p,{quantifier:"some",term:["state","NeedsReconciliation"]},full);
  assert.equal(end.automatic,true);
  assert.equal(end.event,op+"::Expired");
  assert.equal(end.decision,failure.decision+1);
  assert.equal(end.atMs,failure.at);
  assert.equal(full.state.tag,end.state);
  assert.equal(afterPump(full),full);
});

test("a proposal aimed at instruction three can demonstrate an earlier veto of instruction two",async t=>{
  const file = edit(t,"p.token, amount, p.key,","p.token, amount, req,");
  const {graph,declarations} = load(gamma,file,owner);
  const observer = together(issues(graph,op,windowMs),policy(graph,declarations));
  const {model} = prove(graph,observer);
  const q = observer.questions(model).find(q=>q.field === "sent.key");
  // Force a long abstract suggestion even if this solver prefers the
  // shortest one. The observation still asks about *any* changed key.
  const guidance = {...q,cases:q.cases.map(c=>({...c,
    at:`(and ${c.at} (= ${c.step.pre[sent(op)]} 2))`}))};
  const p = await executable(gamma,file,graph.plan);
  const result = await replay(p,model,guidance,r=>issueObservation(q,r)?.holds === false);
  assert.ok(result.observed,JSON.stringify(result));
  assert.ok(result.stats.prefix.planned > result.stats.prefix.used);
  assert.equal(result.observed.rule.name,"authorized_payment");
  assert.equal(result.observed.commands.filter(c=>c.kind === op).length,1);
  assert.ok(result.observed.reopened);
  assert.ok(result.observed.history.at(-1).rolledBack);
});

test("an independent window check cannot obscure the first excessive payment",async t=>{
  const file = edit(t,"p.attempts + 1","1");
  const report = await review(gamma,file,{policy:owner,fixed:[op+"=6d"],
    required:["Inv_payment_limit","Reach_fifth_payment_request"]});
  assert.equal(report.status,"unverified");
  const [u] = report.subjects;
  const bad = u.questions.find(q=>q.label==="payment_limit");
  assert.equal(bad.status,"refuted",JSON.stringify(bad.search));
  const first = bad.executions[0];
  assert.equal(first.atoms[0].observed,6);
  assert.equal(first.event,"RetryNow");
  assert.equal(first.state,"Paying");
  const t5 = u.questions.find(q=>q.label==="fifth_payment_request").executions.find(x=>x.trace===first.trace);
  assert.ok(t5.decision < first.decision);
  assert.equal(u.traces[first.trace].counts[op],6);
  assert.equal(u.traces[first.trace].reopened,true);
});

test("a declined second attempt cannot meet a requirement to issue twice",async t=>{
  const id = "issue/"+op+"/repeat", required = [id];
  const query = r=>r.subjects[0].questions.find(q=>q.id === id);
  const good = await review(gamma,payout,{required});
  assert.equal(good.status,"met",JSON.stringify(good.failures));
  const witness = query(good).executions[0];
  assert.equal(query(good).boundary,"outbox");
  assert.equal(witness.stage,"publication");
  assert.ok(witness.attempts[0] < witness.attempts[1]);
  assert.equal(good.subjects[0].traces[witness.trace].counts[op],2);

  const changed = edit(t,"p.token, amount, p.key,","p.token, amount, req,");
  const bad = await review(gamma,changed,{required});
  assert.equal(bad.status,"unverified");
  assert.equal(bad.failures[0].id,id);
  assert.equal(query(bad).status,"possible");
  assert.equal(query(bad).executions,undefined);
  const u = bad.subjects[0], key = u.questions.find(q=>q.id === "issue/"+op+"/sent.key");
  assert.equal(key.boundary,"attempt");
  assert.equal(key.status,"refuted");
  const failure = key.executions[0], veto = u.traces[failure.trace];
  assert.equal(failure.stage,"proposal");
  assert.equal(veto.rule,"authorized_payment");
  assert.equal(veto.result,"refused");
  assert.equal(veto.counts[op],1);
});
