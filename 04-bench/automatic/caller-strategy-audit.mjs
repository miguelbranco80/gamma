// Count possible idle tags from the earlier live-work check. Keep each
// failed search in the denominator and repeat each positive solver result.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {globSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {callerStrategies,checkedCallerStrategies} from "../../compiler/bin/model/caller-strategy.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {gamma} from "./choice-cases.mjs";

const count={files:0,caller:0,proved:0,clocks:0,steps:{},ends:{},programs:{},histories:0,queries:0,remaining:[]};
const add=(set,key)=>set[key]=(set[key]??0)+1;
for (const file of globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()) {
  if (!/^(machine|task) /m.test(readFileSync(file,"utf8"))) continue;
  const p=await enforcedProgram(gamma,file), {digest}=p.info;
  const work=liveWork(gamma,p);
  count.files++;
  if (work.coverage!=="caller") continue;
  count.caller++;
  const dir=mkdtempSync(join(tmpdir(),"gamma-idle-"));
  try {
    const report=await callerStrategies(gamma,file,digest,work,dir);
    assert.ok(report);
    if (report.status!=="proved") {
      assert(["unverified","open"].includes(report.status),file+" "+report.error);
      count.remaining.push({file,reason:report.reason??report.error,missing:report.missing});
      continue;
    }
    const {rows,proof}=checkedCallerStrategies(JSON.parse(JSON.stringify(report)),digest);
    assert.deepEqual(rows.map(r=>r.rule.state).sort(),[...new Set(work.gaps.map(g=>g.tag))].sort());
    const path=join(dir,proof.file);
    assert.equal(hash(readFileSync(path)),proof.digest);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8",timeout:15000}).trim().split(/\s+/),proof.expected);
    count.proved++;
    count.queries+=proof.expected.length;
    for (const {rule,sequence,example} of rows) {
      count.histories+=1+(example.additional?.length??0);
      add(count.steps,rule.effect.kind);
      add(count.ends,sequence.kind);
    }
    if (rows.some(({rule:{clock:c}})=>c.min>Number.MIN_SAFE_INTEGER || c.max<Number.MAX_SAFE_INTEGER || c.waitFor))
      count.clocks++;
    const result=rows.some(x=>x.sequence.kind==="move")?"move":
      rows.some(x=>x.sequence.kind==="choice")?"choice":rows.some(x=>x.sequence.kind==="work")?"work":"terminal";
    add(count.programs,result);
    console.log(file,result,rows.length);
  } finally {rmSync(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify(count));
