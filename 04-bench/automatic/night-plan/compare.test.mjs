import assert from "node:assert/strict";
import test from "node:test";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {receiptAsymmetry,checkedAsymmetry} from "../../../compiler/bin/model/receipt-asymmetry.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {variants} from "./variants.mjs";

// These are expectations about contrasts between the two routes in
// one program. A bad write or a missing check on both sides is silent.
const expected={
  a:["sky.filter"],e:["minutes"],f:["autoGuide","manualGuide"]
};
for (const [name,program] of Object.entries(variants())) test("one file · "+name,async t=>{
  const {file,dir}=fixture(t,program);
  const facts=sourceFacts(gamma,file,dir);
  const report=await receiptAsymmetry(gamma,file,facts);
  const fields=expected[name]??[];
  assert.equal(report?.status,fields.length?"sampled":"open",report?.error);
  assert.equal(report.stats.replays,8*fields.length);
  const rows=checkedAsymmetry(report,facts,dir);
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const found=rows.filter(r=>r.loss===loss);
    assert.deepEqual(found.map(r=>r.field).sort(),fields.map(k=>"input."+k));
    for (const {sample:s,required} of found) {
      const c=s.control;
      assert.equal(c.changed,"direct");
      assert.deepEqual([c.direct,c.recovered,s.direct,s.recovered].map(x=>x.ending.views.v1),
        ["Scheduled","Scheduled","Contact the desk","Scheduled"]);
      const initial=s.start.inputs[0].init;
      const before=c.direct.history.inputs[0].event.payload,after=s.direct.history.inputs[0].event.payload;
      assert.equal(before.request,initial.code);
      assert.equal(after.request,initial.code);
      assert.equal(after.sky.catalog,initial.target.catalog);
      assert.deepEqual(before.sky,initial.target);
      if (name==="a") {
        assert.notEqual(after.sky.filter,initial.target.filter);
        assert.equal(required.fact.b,"start.target.filter");
      }
      if (name==="e") {
        assert.ok(before.minutes>initial.minimum);
        assert.equal(after.minutes,initial.minimum);
        assert.deepEqual(required.fact,{a:"input.minutes",op:">",b:"start.minimum"});
      }
      if (name==="f") {
        assert.notEqual(before.autoGuide,before.manualGuide);
        assert.equal(after.manualGuide || after.autoGuide,false);
        assert.equal(required.fact.op,"or");
      }
    }
  }
});
