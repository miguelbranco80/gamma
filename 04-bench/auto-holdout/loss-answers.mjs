// Rebuild the proof for the archived sources. Ignore the owner labels
// and expected verdicts. Check each solver answer against the saved file.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "../automatic/choice-cases.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {lossAnswerProof,checkedLossAnswers} from "../../compiler/bin/model/loss-answer-proof.mjs";
import {lossExclusions} from "../../compiler/bin/model/loss-answer-text.mjs";

const dir=process.argv[2];
assert.ok(dir,"Pass a historical single-file run");
const json=f=>JSON.parse(readFileSync(f));
const manifest=json(join(dir,"manifest.json"));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const total={programs:manifest.length,sampled:0,proofs:0,operations:0,questions:0,excluded:0,open:0,checks:0};

for (const {app,id,sourceSHA256} of manifest) {
  const root=join(dir,"single",app,id), file=join(root,"app.gamma");
  const run=json(join(root,"run.json"));
  const data=readFileSync(join(root,run.args.at(-1),"report.json"));
  assert.equal(hash(data),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const e=JSON.parse(data).evidence, digest=e.currentExecutions?.program?.digest;
  if (!digest || e.currentExecutions.status!=="sampled") continue;
  total.sampled++;
  const out=mkdtempSync(join(tmpdir(),"gamma-loss-answers-"));
  try {
    const x=await lossAnswerProof(gamma,file,e,out);
    if (!x) continue;
    assert.equal(x.status,"analyzed",app+"/"+id+" "+x.error);
    const copy=JSON.parse(JSON.stringify(x));
    const rows=checkedLossAnswers(copy,digest,out);
    assert.deepEqual(rows,x.rows);
    assert.deepEqual(rows,lossExclusions({...e,lossAnswers:copy},digest));
    const actual=execFileSync("z3",[join(out,x.proof.file)],{encoding:"utf8",timeout:30000});
    assert.deepEqual(actual.trim().split(/\s+/),["sat","unsat",...rows.map(r=>r.excluded?"unsat":"sat")]);
    const excluded=rows.filter(r=>r.excluded).length;
    total.proofs++;
    total.operations+=new Set(rows.map(r=>r.operation)).size;
    total.questions+=rows.length;
    total.excluded+=excluded;
    total.open+=rows.length-excluded;
    total.checks+=rows.length+2;
    console.log(app,id,excluded,"of",rows.length,"excluded");
  } finally {rmSync(out,{recursive:true,force:true});}
}
assert.ok(total.questions>0 && total.open>0 && total.excluded>0);
console.log(JSON.stringify(total));
