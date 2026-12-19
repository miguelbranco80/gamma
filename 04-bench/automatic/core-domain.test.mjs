import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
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
