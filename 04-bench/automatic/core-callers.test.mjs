import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { dirname,join } from "node:path";
import { test } from "node:test";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { premise,queries } from "../../compiler/bin/core/proof.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name+".gamma");
const task = path("exp4-payments/payout-v2"), writer = path("exp4-payments/writer");
const publish = path("exp5-publish/publish"), indexer = path("exp5-publish/indexer");

function edited(t,file,from,to) {
  const source = readFileSync(file,"utf8");
  assert.equal(source.split(from).length,2);
  const tmp = fixture(t,source.replace(from,to));
  copyFileSync(join(dirname(file),"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  return tmp.file;
}

function pair(caller=task,worker=writer) {
  const a = structural(gamma,caller), b = structural(gamma,worker);
  prepare(a,b);
  prepare(b,a);
  certify(a);
  certify(b);
  return [a,b];
}

test("the local answer refers to the queued subject even if it differs from a saved field",t=>{
  const wrong = edited(t,task,"posting: posting","posting: authorization");
  const weak = edited(t,task," && proof.posting == item.posting","");
  for (const [file,queued,saved] of [[task,"unsat","unsat"],[wrong,"unsat","sat"],[weak,"sat","sat"]]) {
    const [{model,report}] = pair(file);
    const s = model.steps.find(s=>s.h.event === "Ledger.record::Recorded");
    const p = s.pre, n = p["@pending/Ledger.record"];
    const answer = p["input.posting"], subject = p["@request/Ledger.record/request.item.posting"];
    assert.equal(report.delivery.find(r=>r.event === s.h.event).subject,"stored when unique");
    assert.ok(answer && subject && n);
    const tries = ["true",`(= ${n} 0)`,`(distinct ${answer} ${subject})`,
      `(distinct ${answer} ${p["saved.posting"]})`,`(distinct ${s.post["@pending/Ledger.record"]} 0)`];
    const jobs = tries.map((expr,i)=>({id:"case"+i,term:`(and ${i === 1 ? "true" : premise(model,s.node)} ${s.guard} ${expr})`}));
    assert.deepEqual(queries(model.header,jobs).answers,["sat","unsat",queued,saved,"unsat"]);
  }
});
