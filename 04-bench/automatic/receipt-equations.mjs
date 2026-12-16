// Repeat an existing survey with the prefixes that reached an actual
// receipt. Keep programs with no such prefix in the denominator.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,readdirSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { hash } from "../../compiler/bin/model/load.mjs";
import { question } from "../../compiler/bin/model/receipt-equation.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dirs = process.argv.slice(2);
const reopen = dirs[0]==="--reopen";
if (reopen) dirs.shift();
assert(dirs.length,"node receipt-equations.mjs REVIEW_DIRECTORY ...");
for (const dir of dirs) {
  const rows = readdirSync(dir).filter(name=>/^review-\d+$/.test(name));
  const paths = rows.length ? rows.map(name=>join(dir,name)) :
    readdirSync(join(dir,"single")).map(name=>join(dir,"single",name,"proof"));
  const counts = {programs:paths.length,comparisons:0,proved:0,open:0,unsupported:0,publicDifferences:0,unreached:0};
  for (const path of paths.sort()) {
    const {files:[src],evidence:e} = JSON.parse(readFileSync(join(path,"report.json")));
    const samples = e.receiptPaths?.samples ?? [];
    if (!samples.length) continue;
    const file = resolve(path,"..",src), digest = e.currentExecutions.program.digest;
    const out = mkdtempSync(join(tmpdir(),"gamma-receipt-survey-"));
    try {
      const groups = new Map(samples.map((s,i)=>[i,[s.start.inputs]]));
      const r = await receiptPaths(bin,file,digest,{groups,gaps:[]},e.afterLoss,out,
        reopen ? "UncertainCrash" : "TimedOut");
      if (reopen && r.status==="unreached") {
        counts.unreached+=samples.length;
        continue;
      }
      assert.equal(r.status,"sampled",path+" "+(r.error??""));
      assert.equal(r.program.digest,digest);
      for (const prior of samples) {
        const target = question(prior,reopen ? prior.write.kind+"::UncertainCrash" : undefined);
        const i = r.samples.findIndex(s=>JSON.stringify(target)===JSON.stringify(question(s)));
        if (reopen && i<0) { counts.unreached++; continue; }
        assert(i>=0,path);
        const s = r.samples[i];
        if (reopen) {
          assert.equal(s.recovered.history.read.boot,2);
          assert.equal(s.recovered.history.reboots.length,1);
        } else if (prior.difference) assert(s.difference,path);
        const row = r.agreement.rows.find(x=>x.sample===i);
        assert(["proved","open","unsupported"].includes(row.status));
        counts.comparisons++;
        counts[row.status]++;
        counts.publicDifferences+=Number(!!s.difference);
        if (row.status!=="proved") continue;
        assert(s.sameTerminal && !s.difference);
        const script = join(out,row.proof.file);
        assert.equal(row.proof.build,digest);
        assert.equal(row.proof.digest,hash(readFileSync(script)));
        assert.deepEqual(invoke(out,"z3",[script]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
      }
    } finally { rmSync(out,{recursive:true,force:true}); }
  }
  console.log(dir,JSON.stringify(counts));
}
