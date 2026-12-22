// Run the unchanged release list through the public CI interface. This is a
// second consumer of the original inputs, independent of the models job.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { coreChecks } from "../../scripts/core-checks.mjs";

const root=resolve(import.meta.dirname,"../..");
const parent=join(root,"gamma-reports");
mkdirSync(parent,{recursive:true});
const out=mkdtempSync(join(parent,"owners-"));
console.log("Evidence in",out);
const runs=new Map();
let checked=0;
const examples={
  "core-payout":["payout",2,7,40],
  "core-writer":["writer",1,1,12],
  "core-upgrade":["writer",1,1,12]
};

coreChecks((name,compiler,verb,file,profile,...args)=>{
  assert.equal(verb,"verify");
  assert.equal(profile,"--core");
  const [option,directory]=args.slice(-2);
  const [test,cases,orders,assertions]=examples[basename(directory)];
  const scenario=join("04-bench","exp19-rebuild",test+".test.gamma");
  const required=args.flatMap((v,i)=>v==="--require"?[args[i+1]]:[]);
  const command=["ci",file,"--test",scenario,...args,"--json"];
  const p=spawnSync(compiler,command,{cwd:root,encoding:"utf8",timeout:300000,maxBuffer:64<<20});
  assert.ifError(p.error);
  assert.ok(p.stdout,name+" "+p.stderr);
  const r=JSON.parse(p.stdout);
  if (p.status!==0) console.error(name,r.failures,r.tests?.example,p.stderr);
  assert.equal(p.status,0,name);
  assert.equal(r.status,"met");
  assert.deepEqual(r.failures,[]);
  assert.equal(r.tests.status,"passed");
  assert.deepEqual([r.tests.cases,r.tests.orders,r.tests.assertions],[cases,orders,assertions]);
  const core=r.verification;
  assert.equal(core.completed,true);
  assert.equal(core.status,"met");
  assert.deepEqual(core.failures,[]);
  for (const id of required) assert.ok(core.required.includes(id),id);
  if (args.includes("--lean")) assert.ok(core.kernel?.digest);
  if (option==="--out") {
    assert.ok(!runs.has(directory));
    runs.set(directory,{required:core.required,assumptions:r.assumptions,tests:r.tests});
  } else {
    assert.equal(option,"--recheck");
    assert.equal(core.recheck?.status,"reproduced");
    assert.deepEqual({required:core.required,assumptions:r.assumptions,tests:r.tests},runs.get(directory));
    runs.delete(directory);
    checked+=required.length;
  }
  console.log(name,"·",required.length,"pinned ·",core.required.length,"total ·",orders,"SQLite orders");
  return true;
},join(root,"compiler/bin/gamma"),out);
assert.equal(runs.size,0,"Missing replay");
assert.equal(checked,38);
console.log(checked+"/38 release requirements reproduced together with the owner declarations and examples");
