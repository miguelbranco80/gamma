import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {programs} from "../variants.mjs";
import {failures} from "./expected.mjs";
import {controls,cut,run} from "./recipient.mjs";

const gamma=fileURLToPath(new URL("../../../../compiler/bin/gamma",import.meta.url));
const runtime=new URL("../../../../runtime/src/index.ts",import.meta.url).href;
const child=fileURLToPath(new URL("./recipient.mjs",import.meta.url));

test("compare a build worker order with an independent controller",async t=>{
  const root=mkdtempSync(join(tmpdir(),"worker-counts-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.deepEqual(Object.keys(programs),Object.keys(failures));
  for (const [name,source] of Object.entries(programs)) {
    const path=join(root,name+".gamma");
    writeFileSync(path,source);
    execFileSync(gamma,["build",path,join(root,name+".ts"),"--runtime-import",runtime]);
  }
  for (const folder of ["normal","interrupted"]) mkdirSync(join(root,folder));
  const totals={runs:70,recovered:0,different:16,wrongTarget:10,wrongStatus:11};
  await t.test("uninterrupted",async()=>assert.deepEqual(await run(root,"normal"),totals));
  await t.test("process exit during the occupancy check",async()=>{
    const proc=spawnSync(process.execPath,[child,root],{encoding:"utf8",timeout:30000});
    if (proc.error) throw proc.error;
    assert.equal(proc.status,cut,proc.stdout+proc.stderr);
    assert.deepEqual(await run(root,"resume"),{...totals,recovered:70});
  });
  await t.test("operator sees the same status when the provider lies",()=>controls(root));
});
