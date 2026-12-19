import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { inspect,load,qualify } from "../../compiler/bin/core/load.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const bench = join(import.meta.dirname,"../exp2-payout");
const payout = join(bench,"payout.gamma"), policy = join(bench,"payout.policy");

test("the same checked AST supplies ordinary verification and the shared core", () => {
  const base = load(gamma,payout);
  const owner = load(gamma,payout,policy);
  assert.deepEqual(base.graph.plan.resources,{
    types:["BudgetCheckHandle","ComplianceCheckHandle"],required:[],
    optional:{Checking:["budget","compliance"],Draining:["budget","compliance"]}
  });
  assert.equal(base.graph.plan.digest,owner.graph.plan.digest);
  assert.equal(base.graph.plan.checkedEffects,owner.graph.plan.checkedEffects);
  assert.deepEqual(owner.declarations.filter(r=>r.origin === "program"),base.declarations);
  const limit = owner.declarations.find(r=>r.name === "payment_limit");
  assert.equal(limit.origin,"policy");
  assert.deepEqual(limit.term,["sent","Bank.bank_payout","<=",5]);
  assert.match(owner.policy.split("\n")[limit.line-1],/payment_limit/);
  assert.deepEqual(owner.declarations.find(r=>r.name === "fifth_payment_request").term,
    ["sent","Bank.bank_payout","==",5]);
});

test("a policy may only add public obligations to a valid program", t => {
  const { dir } = fixture(t,"");
  const file = join(dir,"bad.policy");
  for (const source of ["invariant wrong: always (in Paying)", "witness unknown: sent(Bank.missing) == 2",
      'assumes too_easy: "All retries succeed."']) {
    writeFileSync(file,`contract { ${source} }`);
    assert.throws(() => load(gamma,payout,file),/error\[E070[48]\]/);
  }
});

test("the full site inventory precedes the solver, the exchange predicates stay bound to it",()=>{
  const input = inspect(gamma,payout,policy,["Bank.bank_payout=6d"]);
  assert.deepEqual(input.windows,[{operation:"Bank.bank_payout",duration:518400000}]);
  const count = input.graph.sites.length;
  assert.ok(count > 0);
  assert.throws(()=>prove(input.graph),/correspondence/);
  qualify(input);
  assert.equal(input.graph.sites.length,count);
  input.graph.plan.exchanges.entries[0].predicate.rules[0].accepts = "true";
  assert.throws(()=>prove(input.graph),/changed effects/);
  assert.throws(()=>inspect(gamma,payout,policy,["Bank.bank_payout=6d","Bank.bank_payout=5d"]),/duplicate window/);
});
