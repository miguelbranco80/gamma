import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { hash } from "../../compiler/bin/model/load.mjs";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { finite,cell,validate } from "../../compiler/bin/core/finite.mjs";
import { enumerate } from "../../compiler/bin/core/enumerate.mjs";
import { gamma,fixture } from "./choice-cases.mjs";

const dir = name=>join(import.meta.dirname,"..",name);
function checked(file,opts,peer) {
  const u = structural(gamma,file,opts);
  prepare(u,peer && structural(gamma,peer));
  certify(u);
  return u;
}
const copy = table=>JSON.parse(JSON.stringify(table));

test("same payment states, distinct issue counts and joint feasibility",async t=>{
  const u = checked(dir("exp2-payout/payout.gamma"),{policy:dir("exp2-payout/payout.policy")});
  const out = fixture(t,"").dir;
  const {table,proof} = await finite(u,out);
  assert.equal(table.shape.temporal.length,4);
  assert.deepEqual(table.shape.gaps,[]);
  const cells = table.states.map((_,i)=>cell(table,i+1));
  assert.deepEqual(cells.filter(c=>c.tag === "RetryWait").map(c=>c.counts["Bank.bank_payout"]).sort(),[1,2,3,4]);
  const start = table.moves.find(m=>m.from === 0);
  assert.deepEqual(cell(table,start.to).calls,["Checks.run_budget","Checks.run_compliance"]);
  assert.ok(cell(table,start.to).armed);
  const fifth = table.moves.filter(m=>m.marks.includes("witness/policy/fifth_payment_request"));
  assert.ok(fifth.length);
  assert.ok(fifth.every(m=>cell(table,m.to).counts["Bank.bank_payout"] === 5));
  assert.ok(!table.moves.some(m=>m.marks.some(k=>k.startsWith("bad/"))));
  assert.equal(proof.expected.length,u.model.steps.length+table.moves.length);
  const input = readFileSync(join(out,proof.file),"utf8");
  assert.equal(hash(input),proof.digest);
  assert.deepEqual(execFileSync("z3",["-in"],{input,encoding:"utf8"}).trim().split(/\s+/),proof.expected);

  const event = "Bank.bank_payout::TimedOut";
  const lost = copy(table);
  lost.moves = lost.moves.filter(m=>m.event !== event);
  assert.throws(()=>validate(u,lost),/Omitted transition/);
  const changed = copy(table);
  changed.shape.timers[0].delayMs++;
  assert.throws(()=>validate(u,changed),/changed projection/);
  const timer = copy(table);
  const c = timer.states[start.to-1];
  c.values = c.values.filter(k=>k !== "@armed");
  assert.throws(()=>validate(u,timer),/Omitted transition/);
});

test("Writer and the publisher each consume the head ticket in one projected decision",async()=>{
  for (const [worker,caller] of [["exp4-payments/writer","exp4-payments/payout-v2"],
    ["exp5-publish/indexer","exp5-publish/publish"]]) {
    const u = checked(dir(worker+".gamma"),{},dir(caller+".gamma"));
    const {table} = await finite(u);
    const answers = table.moves.filter(m=>m.marks.includes("answer/0"));
    assert.ok(answers.length >= 2);
    for (const m of answers) {
      assert.equal(cell(table,m.to).tickets,cell(table,m.from).tickets-1);
      assert.ok(m.marks.includes("witness/batch/reply"));
      const problems = m.marks.filter(k=>k.startsWith("bad/"));
      if (worker.includes("indexer") && problems.length)
        assert.deepEqual(problems,["bad/caller/Catalog.publish/decision_matches"]);
      else assert.deepEqual(problems,[]);
    }
    if (worker.includes("indexer")) {
      // Even a well-correlated receipt can violate the caller's rule.
      assert.ok(answers.some(m=>m.marks.includes("bad/caller/Catalog.publish/decision_matches")));
      assert.ok(answers.some(m=>!m.marks.some(k=>k.startsWith("bad/"))));
    }
    const torn = copy(table);
    const m = torn.moves.find(m=>m.marks.includes("answer/0"));
    m.marks = m.marks.filter(k=>k !== "answer/0");
    assert.throws(()=>validate(u,torn),/Omitted transition/);
    const amount = copy(table);
    const destination = amount.moves.find(m=>m.marks.includes("answer/0"));
    destination.to = destination.from;
    assert.throws(()=>validate(u,amount),/Omitted transition|Changed state tag|Unlisted row/);
  }
});

test("a projection budget and a second outstanding sibling cannot disappear",async t=>{
  const header = "(declare-const n Int)";
  const groups = [{premise:"true",terms:["(<= n 0)","(> n 0)"]}];
  assert.deepEqual((await enumerate(header,groups))[0].sort(),[[false,true],[true,false]]);
  await assert.rejects(enumerate(header,groups,{limit:1}),/budget/);
  const {file} = fixture(t,`module Pair
version 1
external Air { send readonly probe(timeout: Duration) -> Read | TimedOut }
states v1 { Ready terminal Done }
machine Pair() uses Air {
  init() => {
    send Air.probe(timeout: 1s)
    send Air.probe(timeout: 1s)
    enter Ready
  }
  state Ready { on Air.probe::{Read | TimedOut} => enter Done }
}`);
  const u = checked(file);
  const {table} = await finite(u);
  assert.equal(table.shape.capacities["Air.probe"],2);
  assert.deepEqual(cell(table,table.moves[0].to).calls,["Air.probe","Air.probe"]);
  // Corrupt the proposed capacity. The coverage check still has to
  // refute the lost second request independently on the entry edge.
  u.model.graph.world.capacities["Air.probe"] = 1;
  await assert.rejects(finite(u),/concurrent operation/);
});
