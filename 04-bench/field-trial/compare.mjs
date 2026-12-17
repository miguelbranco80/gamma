// Gamma sees only the two source files. Compare its verdict to the independent
// field observations after it returns. Changed output is separate from intent.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "../automatic/choice-cases.mjs";

const {files,affected}=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"replay.mjs"),"packet"]));
const review=process.argv.includes("--review");
const command=review?"review":"refine";
assert.deepEqual(process.argv.slice(2),review?["--review"]:[]);
assert.equal(Object.keys(affected).length,20);
assert.equal(Object.values(affected).filter(xs=>!xs.length).length,6);
const dir=mkdtempSync(join(tmpdir(),"gamma-census-"));
const counts={};
try {
  const base=join(dir,"base.gamma"), next=join(dir,"edit.gamma");
  writeFileSync(base,files["baseline.gamma"]);
  for (const [id,histories] of Object.entries(affected)) {
    writeFileSync(next,files[id+".gamma"]);
    for (const back of [false,true]) {
      const pair=back?[next,base]:[base,next];
      const job=spawnSync(gamma,[command,...pair,"--json"],{encoding:"utf8",timeout:300000,maxBuffer:48<<20});
      assert.ifError(job.error);
      assert.equal(job.stderr,"");
      const r=JSON.parse(job.stdout);
      const equal=!histories.length;
      const missing=back && id==="31ef3af50e9a";
      const expected=review ? equal?"preserved":missing?"incompatible":"changed" : equal?"proved":"unverified";
      assert.equal(r.status,expected,id+" "+(back?"reverse":"forward"));
      assert.equal(job.status,equal?0:review?1:2,id);
      const e=r.evidence;
      if (review && equal) {
        assert.equal(e.proof.status,"proved",id);
        assert.equal(e.proof.enforcement,"included",id);
        assert.ok(e.proof.proven.includes("freshDecisionEquivalence"),id);
      }
      if (review && !equal) {
        if (missing) assert.match(JSON.stringify(e.compatibility),/E0415/,id);
        assert.equal(e.search?.change?.replayed,true,id);
      }
      counts[r.status]=(counts[r.status]??0)+1;
      console.log(id,back?"reverse":"forward",histories.length,r.status,review && !equal?"replayed":"");
    }
  }
  console.log(command,counts);
} finally {rmSync(dir,{recursive:true,force:true});}
