import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {variants} from "../variants.mjs";
import {names} from "./casebook.mjs";
import {batch,controls,interruptions,interrupted} from "./exercise.mjs";

const gamma=fileURLToPath(new URL("../../../../compiler/bin/gamma",import.meta.url));
const runtime=new URL("../../../../runtime/src/index.ts",import.meta.url).href;
const worker=fileURLToPath(new URL("./exercise.mjs",import.meta.url));

test("same ticket and booking answer can hide a wrong collection quantity",async t=>{
  const root=mkdtempSync(join(tmpdir(),"harvest-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.deepEqual(Object.keys(variants),names);
  for (const [name,text] of Object.entries(variants)) {
    const file=join(root,name+".gamma");
    writeFileSync(file,text);
    execFileSync(gamma,["build",file,join(root,name+".ts"),"--runtime-import",runtime]);
  }
  await t.test("full depot, read timeout, stale adapter and duplicate recipient",()=>controls(root));
  for (const phase of ["normal",...interruptions]) {
    await t.test(phase==="normal"?"no interruption":"process exit · "+phase,async()=>{
      mkdirSync(join(root,phase));
      if (phase!=="normal") {
        const child=spawnSync(process.execPath,[worker,root,phase],{encoding:"utf8",timeout:30000});
        if (child.error) throw child.error;
        assert.equal(child.status,interrupted,child.stdout+child.stderr);
      }
      assert.deepEqual(await batch(root,phase),{jobs:81,wrong:25});
    });
  }
});
