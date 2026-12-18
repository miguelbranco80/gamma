// Compare isolated one-file reviews. No variant gets another version or
// the external receipt book. Rebuild all controls from a single source.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {allowance,trials,faultyAdapter} from "./oracle.mjs";

const root=resolve(process.env.GAMMA_ROOT??join(import.meta.dirname,"../.."));
const gamma=join(root,"compiler/bin/gamma");
const {SqliteGammaStore:Store}=await import(pathToFileURL(join(root,"runtime/src/index.ts")));
const out=resolve(process.argv[2]??mkdtempSync(join(tmpdir(),"greenhouse-")));
mkdirSync(out,{recursive:true});
console.log("Results in",out);
const garden=readFileSync(join(import.meta.dirname,"garden.gamma"),"utf8");
const debit="enter Open(p.before - actual)";
const sources={
  garden,
  equivalent:garden
    .replace("if w.litres <= left {","if w.litres > left { stay Open(left) }\n      else {")
    .replace("} else { stay Open(left) }","}")
    .replace("if actual <= p.asked {","if actual > p.asked { enter Inspect }\n      else {\n        let after = p.before - actual")
    .replace(debit,"enter Open(after)").replace("} else { enter Inspect }","}"),
  reset:garden.replace(debit,"enter Open(allowance - actual)"),
  asked:garden.replace(debit,"enter Open(p.before - p.asked)"),
};
assert.equal(new Set(Object.values(sources)).size,4);
const oracle={allowance,files:{}},results={},bodies={};
for (const [name,source] of Object.entries(sources)) {
  const dir=join(out,name);
  mkdirSync(dir);
  const write=(path,data)=>writeFileSync(join(dir,path),data);
  const run=(...args)=>execFileSync(gamma,args,{cwd:dir,encoding:"utf8",timeout:180000,maxBuffer:16<<20});
  write("garden.gamma",source);
  const brief=run("review","garden.gamma","--brief","--out","evidence");
  const full=run("review","garden.gamma");
  const explain=run("explain","garden.gamma");
  write("brief.txt",brief);
  write("full.txt",full);
  write("explain.txt",explain);
  const report=JSON.parse(readFileSync(join(dir,"evidence/report.json"),"utf8"));
  assert.equal(report.status,"analyzed");
  const json=JSON.stringify(report,(_,x)=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x)?"HASH":x);
  bodies[name]={brief,full,explain,json};
  run("build","garden.gamma",join(dir,"app.ts"),"--local");
  const app=await import(pathToFileURL(join(dir,"app.ts")));
  const cases=oracle.files[name]=trials(Store,app,dir);
  if (name==="garden") oracle.badAdapter=faultyAdapter(Store,app,dir);
  const same=field=>bodies.garden[field]===bodies[name][field];
  results[name]={sameBrief:same("brief"),sameFull:same("full"),sameExplain:same("explain"),sameExceptHashes:same("json"),
    repeat:cases.repeat.measuredTotal,partial:cases.partial.measuredTotal,
    deviations:Object.keys(cases).filter(k=>cases[k].issues.length),
    reopens:Object.values(cases).reduce((n,t)=>n+t.boots-1,0)};
}
for (const [file,data] of [["oracle",oracle],["summary",results]])
  writeFileSync(join(out,file+".json"),JSON.stringify(data,null,2)+"\n");
console.table(results);
const files=oracle.files;
assert.deepEqual(files.garden,files.equivalent);
assert.deepEqual(results.garden.deviations,[]);
assert.deepEqual(results.reset.deviations,["repeat","partial","refused"]);
assert.deepEqual(results.asked.deviations,["partial","finishWhileWaiting"]);
assert.deepEqual([results.garden.repeat,results.reset.repeat,results.garden.partial,results.asked.partial],[8,16,10,5]);
