import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { join } from "node:path";
import { SqliteGammaStore,createRunner,RefinementError } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const source = `module Bins
version 1
type Count = Int where self == 211 * 19
type Empty = Int where self < 2 && self >= 2
event { Replace(Count) Read(Bool) }
states v1 { Full(Count) terminal Done(Int) }
machine Bins(size: Count) {
  init(spare: Option<Empty>) => enter Full(size)
  state Full(n) {
    on Replace(x) => stay Full(x)
    on Read(first) => {
      let a = 1 / n
      if first { enter Done(2 / a) } else { enter Done(3 / n) }
    }
  }
}`;

test("review and mandatory proofs receive the same admissions, paths and assignments", t => {
  for (const file of [fixture(t,source).file,join(import.meta.dirname,"../exp4-payments/writer.gamma")]) {
    const read = flag => JSON.parse(execFileSync(gamma,[flag,file],{maxBuffer:16<<20}));
    const ordinary = read("__induction-plan");
    assert.deepEqual(read("__core-plan").plan,ordinary);
    assert.ok(ordinary.handlers.every(h=>h.admission && h.routes.every(r=>r.evaluations)));
    if (file.endsWith("writer.gamma"))
      assert.ok(ordinary.handlers.some(h=>h.routes.some(r=>r.localAnswers?.length)));
  }
});

function admitted(plan, h, inputs) {
  const tests = [h.domain, ...h.admission.map(x => x.test),
    ...Object.entries(inputs).map(([key, value]) => `(= ${h.vars[key]} ${value})`)];
  const input = plan.smt + tests.map(t => `(assert ${t})\n`).join("") + "(check-sat)\n";
  return execFileSync("z3", ["-in", "-smt2"], { encoding: "utf8", input }).trim();
}

test("the same value crosses launch and caller gates independently of saved data", t => {
  const plan = inductionPlan(gamma, fixture(t, source).file, undefined, { events: true });
  const [start, replace, read] = plan.handlers;
  assert.deepEqual(start.admission.map(x => x.path), ["start.size", "init.spare.#Some"]);
  assert.deepEqual(replace.admission.map(x => x.path), ["start.size", "input"]);
  assert.deepEqual(read.admission.map(x => x.path), ["start.size"]);
  assert.equal(admitted(plan, start, { "start.size": 4009, "init.spare.#isSome": false }), "sat");
  assert.equal(admitted(plan, start, { "start.size": 4008 }), "unsat");
  assert.equal(admitted(plan, start, { "init.spare.#isSome": true }), "unsat");
  assert.equal(admitted(plan, replace, { input: 4008 }), "unsat");
  // The verifier has to prove a relation to that saved value itself.
  assert.equal(admitted(plan, replace, { input: 4009, saved: 4008 }), "sat");
});

test("two exits on one line inherit just their shared prefix", t => {
  const plan = inductionPlan(gamma, fixture(t, source).file, undefined, { events: true });
  const h = plan.handlers.find(x => x.event === "Read");
  assert.deepEqual(h.sites.map(x => x.label), ["let a", "Done", "Done"]);
  assert.deepEqual(h.routes.map(x => x.evaluations), [[0, 1], [0, 2]]);
});

test("the matched adapter payload crosses the same validator before dispatch and before induction",async()=>{
  const file = join(import.meta.dirname,"timing/safe.gamma");
  const {bindings:{finishMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  const r = createRunner(m,store,{});
  const plan = inductionPlan(gamma,file,undefined,{events:true});
  try {
    r.create("race",{heat:"a"});
    const [left,right] = store.claimPendingOutbox("race",0);
    function submit(claim,payload) {
      const {attemptId,claimGen} = claim, kind = claim.kind+"::Clocked";
      const handler = plan.handlers.find(h=>h.event === kind);
      const model = admitted(plan,handler,{input:payload});
      const send = ()=>r.dispatch("race",{kind,payload,attemptId,claimGen});
      if (payload === 0 || payload > 86400000) {
        assert.equal(model,"unsat");
        assert.throws(send,RefinementError);
        assert.ok(store.ownsClaim(claim));
        return;
      }
      assert.equal(model,"sat");
      return send().state;
    }
    submit(left,0);
    assert.equal(submit(left,1).tag,"Timing");
    submit(right,86400001);
    assert.deepEqual(submit(right,86400000),{tag:"First",value:86399999});
  } finally { store.close(); }
  const r1 = await review(gamma,file,{required:["calculations"]});
  assert.equal(r1.status,"met",JSON.stringify(r1.failures));
});

test("weakening a reply refinement admits an actual failed reaction",async t=>{
  const text = `module Pieces
version 1
type Size = Int where self > 0
external Counter { send readonly count(timeout: Duration) -> Counted(Size) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine Pieces() uses Counter {
  init() => { send Counter.count(timeout: 1s) enter Waiting }
  state Waiting {
    on Counter.count::Counted(n) => enter Done(100 / n)
    on Counter.count::TimedOut => enter Done(0)
  }
}`;
  for (const [bound,status] of [[">","proved"],[">=","refuted"]]) {
    const {file} = fixture(t,text.replace("self >","self "+bound));
    const r = await review(gamma,file,{required:["calculations"]});
    const q = r.subjects[0].questions.find(q=>q.event === "Counter.count::Counted");
    assert.equal(q.status,status,JSON.stringify(q));
    if (bound === ">=") assert.match(q.executions[0].error.message,/division by zero/);
  }
});
