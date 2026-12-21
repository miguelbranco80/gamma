// Read one already completed models run. The gate ran Z3, TLC, Lean,
// the executable programs and the rechecks. This only counts evidence.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { coreChecks } from "../../scripts/core-checks.mjs";
import { root } from "./run.mjs";

assert.equal(process.argv.length,3,"Pass the evidence directory printed by the models group");
execFileSync("git",["diff","--exit-code","abd20a5f","--","scripts/core-checks.mjs"],{cwd:root});
const dir=resolve(process.argv[2]);
const read=file=>JSON.parse(readFileSync(file,"utf8"));
const summary=read(join(dir,"summary.json"));
assert.equal(summary.group,"models");
const jobs=new Map();
coreChecks((name,_,...args)=>{
  const replay=args.at(-2)==="--recheck";
  assert.ok(replay || args.at(-2)==="--out");
  const location=args.at(-1);
  const required=args.flatMap((a,i)=>a==="--require"?[args[i+1]]:[]);
  const hits=summary.results.filter(r=>r.name===name);
  const ok=hits.length===1 && hits[0].ok===true;
  if (replay) {
    const original=jobs.get(location);
    assert.deepEqual(args.slice(0,-2),original.args);
    original.rechecked=ok;
  } else {
    assert.ok(!jobs.has(location) && new Set(required).size===required.length);
    jobs.set(location,{name,args:args.slice(0,-2),required,ok});
  }
  // Enumerate the replay job even if the original failed or is absent.
  return true;
},"compiler/bin/gamma",dir);
assert.deepEqual([...jobs.values()].map(j=>j.required.length),[11,21,6]);
let count=0;
for(const [location,job] of jobs) {
  const {name,required,ok,rechecked}=job;
  let report;
  try { report=read(join(location,"report.json")); }
  catch (error) { console.error(name,error.message); }
  const complete=ok && rechecked && report?.completed && report.status==="met" && report.failures.length===0;
  const met=required.filter(id=>complete && report.required.includes(id));
  count+=met.length;
  console.log(name,met.length+"/"+required.length,"including replay");
  if (report) {
    const implied=report.required.filter(id=>!required.includes(id));
    if (implied.length) console.log("  Additional requirements outside the 38",implied.join(", "));
  }
}
console.log(count+"/38 named requirements",summary.ok?"models passed":"models incomplete or failed");
assert.equal(count,38);
assert.equal(summary.ok,true);
