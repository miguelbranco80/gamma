import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { load } from "../../compiler/bin/core/load.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { questions,solve } from "../../compiler/bin/core/questions.mjs";
import { clauses,suggest } from "../../compiler/bin/core/horn.mjs";
import { decode,instantiate } from "../../compiler/bin/core/predicates.mjs";
import { gamma } from "./choice-cases.mjs";

test("a solver interpretation is typed, closed and scoped before reuse",()=>{
  const signatures = new Map([["P",{name:"R0",args:[{key:"saved",type:"Int"}]}]]);
  const parse = text=>decode(signatures,text).get("P");
  const wrap = term=>`((define-fun R0 ((x!0 Int)) Bool ${term}))`;
  const v = parse(wrap("(let ((x!0 4) (b x!0)) (<= b x!0))"));
  assert.equal(instantiate(v,{saved:"t3"}),"(<= t3 4)");
  for (const invalid of ["()","(check-sat)",wrap("free"),wrap("(> true 0)"),wrap("x!0"),
    wrap("(< x!0 0)")+" (assert false)",wrap("(R0 0)"),
    wrap("false").replace("Int","Bool"),wrap("false").replace("R0","R1"),
    wrap("(let ((a 1) (b a)) (= a b))")]) {
    assert.throws(()=>parse(invalid),invalid);
  }
});

test("one relation per control state, one clause per edge and per bad prefix",()=>{
  const file = join(import.meta.dirname,"headsets","desk.gamma");
  const {graph} = load(gamma,file);
  const {model} = prove(graph);
  const qs = questions(model);
  const {rows} = solve(model,qs);
  const targets = qs.filter((q,i)=>q.point && rows[i].status === "possible");
  assert.equal(targets.length,3);
  const {signatures,script} = clauses(model,targets);
  assert.equal(signatures.size,graph.states.size);
  assert.equal(script.match(/^\(assert /gm).length,model.steps.length+targets.length);
  const {answer,interpretation} = suggest(script);
  assert.equal(answer,"sat");
  assert.ok(decode(signatures,interpretation).size);
});
