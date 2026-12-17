// Count structural coverage independently of TLC's choice of trace.
// A live handler is weaker than a successful call or a progress proof.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {globSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedWorkExclusion,workExclusion} from "../../compiler/bin/model/work-exclusion.mjs";
import {gamma} from "./choice-cases.mjs";

const counts={programs:0,active:0,caller:0,open:0,extra:0,certificates:0};
function repeat(dir,proof) {
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8",timeout:15000}).trim().split(/\s+/);
  assert.deepEqual(answers,proof.expected);
  counts.certificates++;
}
for (const file of globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()) {
  if (!/^(machine|task) /m.test(readFileSync(file,"utf8"))) continue;
  const p=await enforcedProgram(gamma,file), digest=p.info.digest;
  const dir=mkdtempSync(join(tmpdir(),"gamma-work-"));
  try {
    const base=liveWork(gamma,p,dir);
    if (base.status==="proved") repeat(dir,base.proof);
    const answer=await workExclusion(gamma,file,digest,dir,base);
    assert.notEqual(answer.status,"disagreement",file+" "+answer.error);
    let coverage="open";
    if (answer.status==="existing") coverage=base.coverage;
    else if (answer.status==="proved") {
      const proof=checkedWorkExclusion(JSON.parse(JSON.stringify(answer)),digest);
      assert.ok(proof,file);
      repeat(dir,proof.proof);
      coverage=proof.coverage;
      counts.extra++;
    }
    assert.ok(["open","active","caller"].includes(coverage));
    if (coverage==="open" || answer.status!=="existing")
      console.log(file,coverage,answer.method??answer.reason??answer.error);
    counts.programs++;
    counts[coverage]++;
  } finally {rmSync(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify(counts));
