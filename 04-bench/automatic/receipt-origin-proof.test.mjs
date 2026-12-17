import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {receiptTargets} from "../../compiler/bin/model/receipt-criteria.mjs";
import {limit} from "../../compiler/bin/model/receipt-origin-model.mjs";
import {proveReceiptOrigin} from "../../compiler/bin/model/receipt-origin-proof.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const src=readFileSync(new URL("../exp12-transfer/original.gamma",import.meta.url),"utf8");

async function inputs(t,source=src) {
  const {file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), d=p.info.digest;
  const plan=inductionPlan(gamma,file,d), targets=receiptTargets(await remoteRules(gamma,file,d),d);
  assert.equal(targets.length,2);
  return {p,plan,targets,prove:rows=>proveReceiptOrigin(plan,p,"Fleet.hold",rows??targets)};
}

test("checking a single reply cannot exclude the other way to get the same terminal result",async t=>{
  const {targets,prove}=await inputs(t);
  const full=prove();
  assert.equal(full.claim.only,true);
  for (const {claim,script,proof} of [full,...targets.map(x=>prove([x]))]) {
    assert.equal(claim.only,claim.routes.length===2);
    const checks=["sat","unsat",claim.only?"unsat":"sat",...claim.routes.flatMap(()=>
      ["sat","unsat","unsat","unsat","unsat","unsat","unsat","unsat"])];
    assert.deepEqual(proof.expected,checks);
    assert.deepEqual(solve(script,limit).split("\n"),checks);
  }
});

test("a caller bypass is included even though it has no receipt criterion",async t=>{
  const source=src.replace('on Cancel => { enter Finished(display("Cancelled", 0)) }',
    'on Cancel => { enter Finished(display("Held", 0)) }');
  const {prove}=await inputs(t,source);
  const {claim}=prove();
  assert.equal(claim.only,false);
  assert.ok(claim.routes.every(r=>r.one && r.pairs.every(x=>x.equal)));
});

test("mutually exclusive sends occupy one position in the active batch",async t=>{
  const program=src.replace("target: Target) uses Fleet","target: Target, adjustment: Option<Nat>) uses Fleet");
  const send="send Fleet.hold(offer.order, timeout: 5s, safe_until: offer.deadline)";
  for (const batch of [false,true]) {
    const guarded=batch?send.replace("offer.order,","offer.order with { revision: 17 },"):send;
    const choice="if let Some(r) = adjustment { "+guarded+" } else { "+send+" }";
    const source=program.replace(send,batch?[send,choice,send].join("\n          "):choice);
    const {prove}=await inputs(t,source);
    const {claim,script,proof}=prove();
    assert.deepEqual(solve(script,limit).split("\n"),proof.expected);
    for (const r of claim.routes) {
      assert.ok(r.prior && r.one===!batch);
      assert.deepEqual(r.pairs.filter(x=>!x.equal).map(x=>x.sent),batch?["sent.order.revision"]:[]);
    }
  }
});

test("a new result cannot be certified by dropping a field or a decision",async t=>{
  const {prove,p,plan}=await inputs(t);
  const tOrder=p.layout.types.Order[1], original=tOrder.revision;
  delete tOrder.revision;
  assert.throws(()=>prove(),/Incomplete receipt projection/);
  tOrder.revision=original;
  const init=plan.handlers.find(x=>x.from===null);
  init.routes[0].sends.length=0;
  assert.throws(()=>prove(),CoverageError);
});
