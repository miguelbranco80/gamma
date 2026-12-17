import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { exercise } from "./oracle.mjs";
import { versions } from "./variants.mjs";

const [, , mode,destination] = process.argv;
assert.ok(mode==="check" || mode==="review" && destination,"Use check or review NEW_DIRECTORY");
const root=mode==="check" ? mkdtempSync(join(tmpdir(),"gamma-loans-")) : resolve(destination);
if (mode==="review") mkdirSync(root);
const gamma=resolve(process.env.GAMMA ?? join(import.meta.dirname,"../../../compiler/bin/gamma"));
const read=f=>readFileSync(f,"utf8");
const digest=s=>createHash("sha256").update(s).digest("hex");
const frozen=JSON.parse(read(join(import.meta.dirname,"freeze.json")));
function run(...args) {
  const result=spawnSync(gamma,args,{cwd:root,encoding:"utf8",timeout:180000,maxBuffer:16<<20});
  assert.ifError(result.error);
  assert.equal(result.signal,null,result.stderr);
  return result;
}

try {
  assert.equal(digest(read(join(import.meta.dirname,"intent.md"))),frozen.procedure);
  const builds=new Map();
  for (const [id,body] of versions) {
    assert.equal(digest(body),frozen.cases[id].source,id);
    writeFileSync(join(root,id+".gamma"),body);
    const build=run("build",id+".gamma",id+".ts","--runtime-import",import.meta.resolve("@gamma/runtime"));
    assert.equal(build.status,0,build.stderr);
    builds.set(id,await import(pathToFileURL(join(root,id+".ts"))));
  }
  const results=await exercise(builds,root);
  assert.deepEqual(Object.keys(results),Object.keys(frozen.cases));
  for (const [id,row] of Object.entries(results)) {
    assert.equal(digest(JSON.stringify(row)),frozen.cases[id].observations,id);
    console.log(id,row.boots,"boots",row.queries.length,"queries",row.changes.length,"different observations");
  }
  if (mode==="review") {
    writeFileSync(join(root,"observations.json"),JSON.stringify(results,null,2)+"\n");
    for (const id of versions.keys()) for (const pair of [false,true]) {
      const name=(pair?"pair-":"single-")+id;
      const inputs=pair?["base.gamma",id+".gamma"]:[id+".gamma"];
      const r=run("review",...inputs,"--brief","--out",name);
      assert.ok([0,1,2].includes(r.status),r.stderr);
      writeFileSync(join(root,name+".txt"),r.stdout);
      const report=JSON.parse(read(join(root,name,"report.json")));
      const path=report.evidence.search?.change?.path;
      console.log(name,report.status,path??"");
    }
  }
} finally {
  if (mode==="check") rmSync(root,{recursive:true,force:true});
}
