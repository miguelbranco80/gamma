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

test("two numberings of the same words need different proofs",t=>{
  const code=program(8,14).replace("send release(code: String,","send release(code: String, lane: String,")
    .replace("Gate.release(code, timeout:",'Gate.release(code, "bus", timeout:')
    .replaceAll("if (r.left",'if code == "staff" || (r.left');
  const {file,dir}=fixture(t,code),out=join(dir,"run"),current=join(out,"current");
  execFileSync(gamma,["review",file,"--out",out,"--brief"],{timeout:120000});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const f=e.currentInduction,v=inductionPlan(gamma,file,f.digest,{views:true});
  assert.notEqual(v.strings.indexOf("staff"),inductionPlan(gamma,file).strings.indexOf("staff"));
  for (const k of ["guards","assignments"]) {
    const proof=f.viewProjection.alternate[k],original=f[k].proof;
    assert.equal(proof.digest,v[k].proof.digest);
    assert.notEqual(proof.digest,original.digest);
    assert.equal(proof.file,"view-source-"+k+".smt2");
    rerunProof({proof},current,v[k].proof.expected);
    rerunProof({proof:original},current,original.expected);
    const path=join(current,proof.file),bytes=readFileSync(path);
    writeFileSync(path,readFileSync(join(current,original.file)));
    assert.deepEqual(checkedReceiptViews(e,current),[]);
    writeFileSync(path,bytes);
    const other=structuredClone(f);
    delete other.viewProjection.alternate[k];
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
