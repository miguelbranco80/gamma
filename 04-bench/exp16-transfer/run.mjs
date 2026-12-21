// All programs are built in isolation. Only the two policy profiles see owner claims.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");
const [app,mode = "test"] = process.argv.slice(2);
assert.ok(["stock","charge","build"].includes(app));
assert.ok(["test","study"].includes(mode));
const base = join(root,"gamma-reports/trial16");
mkdirSync(base,{recursive:true});
const dir = mkdtempSync(join(base,app+"-"));
console.log(dir);
const env = {...process.env,TMPDIR:dir};
const {variants,judge} = await import("./"+app+"/cases.mjs");
const read = name => readFileSync(join(import.meta.dirname,app,name),"utf8");
const save = (name,obj) => writeFileSync(join(dir,name+".json"),JSON.stringify(obj,null,2)+"\n");
assert.equal(variants[0].source,read("app.gamma"));
assert.equal(variants[0].id,"original");
assert.equal(new Set(variants.map(v=>v.id)).size,8);
assert.equal(new Set(variants.map(v=>v.source)).size,8);
assert.deepEqual(variants.map(v=>v.kind).sort(),[...Array(5).fill("fault"),"original","safe","safe"]);
const observations = [];
for (const {id,kind,source} of variants) {
  assert.match(id,/^[a-z0-9-]+$/);
  const folder = join(dir,id);
  const db = join(folder,"db");
  mkdirSync(db,{recursive:true});
  writeFileSync(join(folder,"app.gamma"),source);
  for (const args of [["check","app.gamma"],["build","app.gamma","app.ts","--local"]])
    execFileSync(gamma,args,{cwd:folder,env});
  const program = await import(pathToFileURL(join(folder,"app.ts")));
  const {ran,failures} = await judge(program,db);
  assert.ok(Number.isInteger(ran) && ran>=7);
  assert.equal(ran,observations[0]?.ran ?? ran);
  assert.ok(Array.isArray(failures));
  observations.push({id,kind,sha256:createHash("sha256").update(source).digest("hex"),ran,failures});
  console.log(id,ran,failures.length,failures[0] ?? "");
}
save("oracle",observations);
for (const row of observations) assert.equal(row.failures.length>0,row.kind==="fault",row.id);
if (mode==="study") measure();

function measure() {
  const policy = read("intent.policy");
  writeFileSync(join(dir,"intent.policy"),policy);
  const claims = [...policy.matchAll(/^\s*(invariant|witness) (\w+):/gm)]
    .flatMap(([,kind,key])=>["--require",(kind==="invariant"?"Inv_":"Reach_")+key]);
  assert.ok(claims.length && claims.length/2===policy.trim().split("\n").length-2);
  const owner = ["--policy","../intent.policy",...claims];
  const verify = ["verify","app.gamma"];
  const core = [...verify,"--core"];
  const profiles = {
    review:["review","app.gamma"],
    core,
    temporal:[...core,"--temporal","--monotone-time"],
    comparison:["review","../original/app.gamma","app.gamma"],
    ordinaryPolicy:[...verify,...owner],
    corePolicy:[...core,...owner]
  };
  for (const {id} of variants) for (const [profile,args] of Object.entries(profiles)) {
    const start = Date.now();
    const p = spawnSync(gamma,[...args,"--json"],{cwd:join(dir,id),env,
      encoding:"utf8",timeout:120000,maxBuffer:64*1024*1024});
    let report;
    try { report = JSON.parse(p.stdout); } catch { /* preserve diagnostics below */ }
    const run = {args,exit:p.status,signal:p.signal,error:p.error?.code,elapsed:Date.now()-start,
      stderr:p.stderr,raw:report ? undefined : p.stdout,report};
    save(id+"/"+profile,run);
    console.log(id,profile,run.elapsed,run.exit,run.error ?? report?.status ?? "no JSON");
  }
}
