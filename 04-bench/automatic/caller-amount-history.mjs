// Reconstruct the two fixed suites. Only the current source goes into
// each proof. The locked histories and labels stay outside the review.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {callerAmounts,checkedCallerAmounts} from "../../compiler/bin/model/caller-amounts.mjs";
import {auditPair} from "../../compiler/bin/model/caller-amount-runs.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {variants} from "../auto-holdout/fresh/warehouse/variants.mjs";
import {gamma,rerunProof} from "./choice-cases.mjs";

const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
assert.equal(hash(JSON.stringify(variants)),read("../auto-holdout/fresh/freeze.json").hashes.warehouse.cases);
const {files}=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"../field-trial/replay.mjs"),"packet"]));
const census=Object.entries(files).filter(([k])=>k.endsWith(".gamma"))
  .map(([name,source])=>({id:name.slice(0,-6),source}));
const counts={};
let answers=0,runs=0;
for (const [app,cases] of [["census",census],["warehouse",variants]]) for (const {id,source} of cases) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-pair-history-"));
  try {
    const file=join(dir,"app.gamma");
    writeFileSync(file,source);
    const f=sourceFacts(gamma,file,dir);
    const e={currentInduction:f,eventRules:await eventRules(gamma,file,f.digest,undefined,{direct:true})};
    e.callerAmounts=await callerAmounts(gamma,file,e,dir);
    const list=checkedCallerAmounts(JSON.parse(JSON.stringify(e)),dir);
    assert.equal(hash(readFileSync(file)),hash(source));
    assert.ok(!e.callerAmounts || ["open","analyzed"].includes(e.callerAmounts.status),id+" "+e.callerAmounts?.error);
    const laws=[],examples=[];
    for (const q of list) {
      rerunProof(q,dir,q.proof.expected);
      answers+=q.proof.expected.length;
      for (const r of q.rows) if (r.min || r.max)
        laws.push([r.which,r.min && r.max?"equal":r.min?"min":"max",r.key,r.different]);
      examples.push([q.runs.before,q.runs.after].filter(Boolean).map(x=>auditPair(q,x)));
      runs+=examples.at(-1).length;
    }
    const key=app+" · "+(laws.map(([which,result])=>which+" "+result).join(", ") || "open");
    counts[key]=(counts[key]??0)+1;
    console.log(JSON.stringify({app,id,laws,examples}));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify({counts,answers,runs}));
assert.deepEqual({counts,answers,runs},{
  counts:{
    "census · previous min":17,"census · open":1,"census · previous min, previous min":1,
    "census · first min":1,"census · previous max":1,"warehouse · first equal":9,
    "warehouse · open":2,"warehouse · first equal, previous equal":1,"warehouse · first max":1
  },answers:1395,runs:61
});
