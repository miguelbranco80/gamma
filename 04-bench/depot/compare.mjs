// Replay the sealed edits both ways. The compiler sees just two sources.
// The human predictions and observed discrepancies stay outside the inputs.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "../automatic/choice-cases.mjs";
import {key} from "./recipe.mjs";

const observed=JSON.parse(readFileSync(new URL("observations.json",import.meta.url)));
const packet=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"replay.mjs"),"packet"]));
const review=process.argv.includes("--review");
const command=review?"review":"refine", yes=review?"preserved":"proved";
const dir=mkdtempSync(join(tmpdir(),"depot-compare-"));
const counts={};
try {
  const base=join(dir,"base.gamma"), next=join(dir,"edit.gamma");
  writeFileSync(base,packet["baseline.gamma"]);
  for (const {id,equivalent} of key) {
    assert.equal(observed[id].length===0,equivalent);
    writeFileSync(next,packet[id+".gamma"]);
    for (const back of [false,true]) {
      const files=back?[next,base]:[base,next];
      const job=spawnSync(gamma,[command,...files,"--json"],{encoding:"utf8",timeout:180000,maxBuffer:48<<20});
      assert.ifError(job.error);
      assert.equal(job.stderr,"");
      const r=JSON.parse(job.stdout);
      assert.equal(job.status,{[yes]:0,unverified:2,changed:1,incompatible:1}[r.status],id);
      assert.equal(r.status===yes,equivalent,id);
      if (review && !equivalent) {
        // Replacing a handler by an ignore also fails upgrade coverage.
        if (back && id==="175b372a830b") {
          assert.equal(r.status,"incompatible");
          assert.match(JSON.stringify(r.evidence.compatibility),/E0415/);
        } else assert.equal(r.status,"changed",id);
        if (!r.evidence.search?.change?.replayed) {
          // Some boundary inputs are found only by targeting the two source decisions.
          const target=r.evidence.sourceReplay;
          assert.equal(target?.status,"changed",id);
          assert.ok(target.explored.completed>0,id);
          const c=target.change;
          assert.ok(c.queryDigest && c.inputs.length===c.sharedInputs && c.sharedInputs>0,id);
          assert.notDeepEqual(c.before,c.after,id);
          console.log(id,"targeted",c.path,c.sharedInputs);
        }
      }
      counts[r.status]=(counts[r.status]??0)+1;
      console.log(id,back?"reverse":"forward",r.status);
    }
  }
  assert.equal(counts[yes],12);
  console.log(command,counts);
} finally {rmSync(dir,{recursive:true,force:true});}
