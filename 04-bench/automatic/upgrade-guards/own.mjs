// Inspect the rules as shipped. No previous version and no inferred
// intention. Independently rerun the archived solver checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { corpus } from "../bare.mjs";
import { guardsAtSource } from "../../../compiler/bin/model/guard-at-source.mjs";
import { program } from "../../../compiler/bin/model/upgrade-store.mjs";
import { hash } from "../../../compiler/bin/model/load.mjs";

assert.equal(process.argv.length,3,"Pass a fresh output directory");
const root=resolve(import.meta.dirname,"../../.."), bin=join(root,"compiler/bin/gamma");
const out=resolve(process.argv[2]);
mkdirSync(out);
const totals={programs:0,checked:0,unverified:0,answers:0,all:0,none:0,open:0,starts:0,rejected:0};
for (const {file,executable} of corpus(join(out,"programs"))) if (executable) {
  const src=resolve(root,file), p=await program(bin,src);
  const dir=join(out,"case-"+totals.programs++);
  mkdirSync(dir);
  const result=await guardsAtSource(bin,src,{digest:p.info.digest,ignoredEnforcements:p.layout.rules?.length},dir);
  if (!result) continue;
  writeFileSync(join(dir,"evidence.json"),JSON.stringify({file,result},null,2)+"\n");
  if (result.status==="unverified") {
    totals.unverified++;
    console.log(file,result.error);
    continue;
  }
  assert.equal(result.status,"analyzed",file+" "+result.error);
  totals.checked++;
  for (const row of result.checks) {
    totals[row.status]++;
    if (row.status!=="all") console.log(file,row.operation,row.reply,row.status,row.reason??"");
    if (!row.proof) continue;
    const path=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(path)),row.proof.digest);
    const r=spawnSync("z3",[path],{encoding:"utf8",timeout:10000});
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\s+/),row.proof.expected);
    totals.answers+=row.proof.expected.length;
  }
  totals.starts+=result.tried;
  totals.rejected+=result.examples.filter(x=>x.blocked).length;
}
console.log(JSON.stringify(totals));
