import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {inductionPlan,sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {checkViewBasis} from "../../../compiler/bin/model/receipt-evidence.mjs";
import {checkedReceiptViews} from "../../../compiler/bin/model/receipt-views.mjs";
import {fixture,gamma,rerunProof} from "../choice-cases.mjs";
import {program} from "./all-pairs.mjs";

test("decisions and displays share a single numbering and reject swapped proofs",t=>{
  const code=program(8,14).replace("send release(code: String,","send release(code: String, lane: String,")
    .replace("Gate.release(code, timeout:",'Gate.release(code, "bus", timeout:')
    .replaceAll("if (r.left",'if code == "staff" || (r.left');
  const {file,dir}=fixture(t,code),out=join(dir,"run"),current=join(out,"current");
  execFileSync(gamma,["review",file,"--out",out,"--brief"],{timeout:120000});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const f=e.currentInduction,v=inductionPlan(gamma,file,f.digest,{views:true});
  const first=inductionPlan(gamma,file);
  assert.ok(v.strings.includes("staff"));
  assert.deepEqual(v.strings,[...first.strings,...first.observations.strings]);
  assert.equal(v.smt,first.smt+first.observations.smt);
  assert.deepEqual(v.handlers.map(h=>({...h,routes:h.routes.map(({views,...r})=>r)})),first.handlers);
  assert.equal(v.strings.indexOf("staff"),first.strings.indexOf("staff"));
  assert.equal(f.viewProjection.alternate,undefined);
  for (const k of ["guards","assignments"]) {
    const proof=f[k].proof,swap=f[k==="guards"?"assignments":"guards"].proof;
    assert.equal(proof.digest,v[k].proof.digest);
    assert.equal(proof.digest,first[k].proof.digest);
    assert.notEqual(proof.digest,swap.digest);
    assert.equal(proof.file,"source-"+k+".smt2");
    rerunProof({proof},current,v[k].proof.expected);
    const path=join(current,proof.file),bytes=readFileSync(path);
    writeFileSync(path,readFileSync(join(current,swap.file)));
    assert.deepEqual(checkedReceiptViews(e,current),[]);
    writeFileSync(path,bytes);
    const other=structuredClone(f);
    other[k].proof=swap;
    assert.throws(()=>checkViewBasis(v,other),/Different source checks/);
  }
  assert.equal(checkedReceiptViews(e,current).length,2,e.receiptViews?.error);
  checkViewBasis(v,sourceFacts(gamma,file));
});

test("identical queries share one guard and assignment archive",t=>{
  const {file,dir}=fixture(t,program(10,5));
  const f=sourceFacts(gamma,file,dir),v=inductionPlan(gamma,file,f.digest,{views:true});
  assert.equal(f.status,"proved",f.error);
  assert.equal(f.viewProjection.alternate,undefined);
  checkViewBasis(v,f);
});
