// Keep the guard comparison separate from the payload inventory. Count
// the latter even in programs with no grouped sends or enforce rules.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {globSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedMultiple,eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {guardCoverage} from "../../compiler/bin/model/guard-evidence.mjs";
import {guardPlan,requestPlan} from "../../compiler/bin/model/guard-provenance.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {gamma} from "./choice-cases.mjs";

const required=new Set(["04-bench/auto-holdout/dispatch/dispatch.gamma Collecting Revise",
  "04-bench/exp2-payout/payout.gamma Checking CheckTimedOut","04-bench/exp2-payout/payout.gamma Checking Cancel"]);
const totals={programs:0,requests:0,guarded:0,handlers:0,proved:0,refused:0,open:0};
for (const file of globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()) {
  if (!/^(machine|task) /m.test(readFileSync(file,"utf8"))) continue;
  const p=await enforcedProgram(gamma,file), digest=p.info.digest;
  const all=requestPlan(gamma,file),guards=guardPlan(gamma,[file,file]);
  for (const plan of [all,guards]) {
    assert.equal(hash(plan.before),digest);
    assert.equal(plan.after,plan.before);
    guardCoverage([p,p],plan.checks,{allRequests:plan===all});
  }
  const ops=plan=>plan.checks.filter(x=>x.reply===null).map(x=>x.operation);
  assert.deepEqual(all.checks.filter(c=>ops(guards).includes(c.operation)),guards.checks);
  totals.programs++;
  totals.requests+=ops(all).length;
  totals.guarded+=ops(guards).length;
  const dir=mkdtempSync(join(tmpdir(),"gamma-payloads-"));
  try {
    const r=await eventMultiple(gamma,file,digest,dir);
    if (!r) continue;
    assert.equal(r.status,"analyzed",file+" "+r.error);
    const rows=checkedMultiple(JSON.parse(JSON.stringify(r)),digest);
    for (const row of r.rows) {
      const a=rows.find(x=>x.state===row.state && x.event===row.event)?.admission;
      totals.handlers++;
      const result=a?.status??"open";
      assert.ok(["proved","refused","open"].includes(result));
      totals[result]++;
      if (result==="proved") required.delete([file,row.state,row.event].join(" "));
      console.log(file,row.state,row.event,result,a?.reason??row.reason??"");
      for (const proof of a?.proof?[a.proof]:(a?.refusals??[]).map(x=>x.proof)) {
        const path=join(dir,proof.file);
        assert.equal(hash(readFileSync(path)),proof.digest);
        const z3=execFileSync("z3",[path],{encoding:"utf8",timeout:15000});
        assert.deepEqual(z3.trim().split(/\s+/),proof.expected);
      }
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.deepEqual([...required],[]);
console.log(JSON.stringify(totals));
