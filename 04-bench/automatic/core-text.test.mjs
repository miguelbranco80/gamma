import assert from "node:assert/strict";
import { test } from "node:test";
import { review } from "../../compiler/bin/core/review.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const source = `module Labels
version 1
external Press {
  send print_label(label: String, timeout: Duration) -> Printed | TimedOut | UncertainCrash
}
states v1 { Printing(String) terminal Done }
machine Labels(prefix: String) uses Press {
  init() => {
    let label = prefix + "/abc"
    send Press.print_label(label, timeout: 1s)
    enter Printing(label)
  }
  state Printing(old) {
    on Press.print_label::Printed => enter Done
    on Press.print_label::{TimedOut | UncertainCrash} => {
      send Press.print_label(old, timeout: 1s)
      enter Printing(old)
    }
  }
}
contract {
  enforce same_label on Press.print_label(sent) => sent == prefix + "/abc"
}`;
const rule = "send/Press.print_label/same_label";
const stable = "issue/Press.print_label/sent.label";

async function check(t,text) {
  const {file} = fixture(t,text);
  const r = await review(gamma,file,{required:[rule,stable]});
  const [u] = r.subjects;
  assert.ok(u?.compiled,JSON.stringify(r.failures));
  return {r,u,at:key=>u.questions.find(q=>q.id === key)};
}

test("a saved join proves a later guarded send without waiving the first allocation",async t=>{
  const {r,u,at} = await check(t,source);
  assert.equal(r.status,"met");
  assert.equal(at(rule).status,"proved");
  assert.equal(at(stable).status,"proved");
  const site = u.questions.find(q=>q.text);
  assert.equal(site.status,"conditional");
  assert.equal(site.text.limit-site.text.maxInput,4);
  assert.ok(at("issue/Press.print_label/repeat").executions.length);
});

test("a different operand on retry is refused and no second command survives",async t=>{
  const {r,u,at} = await check(t,source.replace("print_label(old","print_label(prefix"));
  assert.equal(r.status,"unverified");
  assert.equal(at(rule).status,"refuted");
  assert.equal(at(stable).status,"refuted");
  const [declined] = at(rule).executions;
  const [change] = at(stable).executions;
  assert.equal(change.trace,declined.trace);
  assert.equal(declined.stage,"veto");
  assert.equal(change.stage,"proposal");
  assert.equal(u.traces[change.trace].counts["Press.print_label"],1);
});

test("a predicate's private literal remains distinct from the first program literal",async t=>{
  const {r,u,at} = await check(t,source.replace('sent == prefix + "/abc"','sent == prefix + "/other"'));
  assert.equal(r.status,"unverified");
  assert.equal(at(rule).status,"refuted");
  assert.equal(at(stable).status,"proved");
  assert.ok(!at("start").executions);
  const [veto] = at(rule).executions;
  assert.equal(veto.stage,"veto");
  assert.equal(veto.decision,1);
  assert.equal(u.traces[veto.trace].reopened,true);
  assert.deepEqual(u.traces[veto.trace].counts,{});
  assert.equal(u.wakes,undefined);
  assert.equal(u.outbox,undefined);
});
