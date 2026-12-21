// Replay the pinned corpus. The CLI receives two programs, never the
// independent test outcomes, variant classification or intended policy.
import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync,writeFileSync } from "node:fs";
import { join,relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { root,gamma,trial } from "./run.mjs";

const output=trial("transfer");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const fixed="04-bench/exp16-transfer";
git("diff","--exit-code","abd20a5f","--",fixed,"scripts/core-checks.mjs");
const head=git("rev-parse","HEAD");
const save=(file,value)=>writeFileSync(file,JSON.stringify(value,null,2)+"\n",{flag:"wx"});
const read=file=>readFileSync(file,"utf8");
const codes={preserved:0,changed:1,unverified:2};
const rows=[];
for (const [app,total] of [["stock",8],["charge",9],["build",10]]) {
  const result=execFileSync(process.execPath,[fixed+"/run.mjs",app,"test"],{cwd:root,encoding:"utf8"});
  const dir=result.split("\n")[0];
  const tested=JSON.parse(read(join(dir,"oracle.json")));
  const {variants}=await import("../exp16-transfer/"+app+"/cases.mjs");
  assert.deepEqual(tested.map(r=>r.id),variants.map(v=>v.id));
  for (const [i,{id,kind,ran,sha256,failures}] of tested.entries()) {
    const folder=join(dir,id);
    const code=read(join(folder,"app.gamma"));
    assert.equal(code,variants[i].source);
    assert.equal(createHash("sha256").update(code).digest("hex"),sha256);
    assert.equal(kind,variants[i].kind);
    assert.equal(ran,total);
    assert.equal(failures.length>0,kind==="fault");
    const args=["review","../original/app.gamma","app.gamma","--json"];
    const run=spawnSync(gamma,args,{cwd:folder,env:{...process.env,TMPDIR:dir},
      encoding:"utf8",timeout:120000,maxBuffer:64<<20});
    let report;
    try { report=JSON.parse(run.stdout); } catch { /* Keep all failed processes in the denominator. */ }
    const {status:exit,signal,error,stderr}=run;
    save(join(folder,"comparison.json"),{args,report,exit,signal,error:error?.message,stderr,
      raw:report?undefined:run.stdout});
    const change=report?.evidence?.search?.change;
    const status=report?.status;
    const complete=!signal && !error && Object.hasOwn(codes,status) && exit===codes[status];
    const replayed=complete && status==="changed" && change?.replayed===true &&
      typeof change.path==="string" && change.path.length>0 && Array.isArray(change.trace) &&
      change.trace.length>0 && Object.hasOwn(change,"before") && Object.hasOwn(change,"after") &&
      !isDeepStrictEqual(change.before,change.after);
    const row={app,id,kind,ran,failures:failures.length,outcome:complete?status:"incomplete",
      replayed,path:change?.path,artifacts:relative(root,folder)};
    rows.push(row);
    console.log(app,id,row.failures+"/"+ran,row.outcome,replayed?change.path:"");
  }
}
const faults=rows.filter(r=>r.kind==="fault");
const safe=rows.filter(r=>r.kind==="safe");
const totals={
  programs:rows.length,histories:rows.reduce((sum,r)=>sum+r.ran,0),
  originals:rows.filter(r=>r.kind==="original" && r.outcome==="preserved").length,
  faults:faults.length,detected:faults.filter(r=>r.replayed).length,
  safe:safe.length,accused:safe.filter(r=>r.outcome==="changed").length,
  proved:safe.filter(r=>r.outcome==="preserved").length,
  unresolved:safe.filter(r=>r.outcome==="unverified").length,
  incomplete:rows.filter(r=>r.outcome==="incomplete").length
};
save(join(output,"results.json"),{head,totals,rows});
console.log(totals);
assert.equal(git("rev-parse","HEAD"),head,"Do not change the checkout during evaluation");
assert.deepEqual([totals.programs,totals.histories,totals.originals,totals.faults,totals.detected,
  totals.safe,totals.accused,totals.incomplete],[24,216,3,15,15,6,0,0]);
assert.ok(safe.filter(r=>r.app==="stock" && r.outcome==="preserved").length===2,
  "Both original equivalence proofs are required");
