// Inventory every declared read after every commit. Compare with the
// report before changing one always-active result on each credited pair.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {checkSourceViews} from "../../compiler/bin/model/view-source.mjs";
import {checkDecisions,CoverageError,withViews} from "../../compiler/bin/model/decision-coverage.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

export function auditViews(gamma,file,dir,base,mutate,sum) {
  const names=base.replySchema.views.map(([name])=>name);
  if (!names.length) return;
  const plan=inductionPlan(gamma,file,base.digest,{views:true,viewOut:dir});
  const report=plan.viewProjection;
  const {checked,infeasible,noResult,open,pairs,rows,unwritten,proof}=report;
  const commits=base.handlers.flatMap((h,i)=>h.routes.map((r,j)=>[i,j,r.to]));
  assert.equal(pairs,commits.length*names.length,file);
  assert.equal(pairs,checked+infeasible+noResult+open,file);
  const unused=base.states.filter(s=>!commits.some(([, ,tag])=>s.tag===tag));
  assert.deepEqual(unwritten,names.flatMap(view=>unused.map(s=>({view,state:s.tag}))),file);
  assert.equal(rows.length,pairs,file);
  for (const [k,n] of Object.entries({pairs,checked,infeasible,noResult,open,unwritten:unused.length*names.length})) sum[k]+=n;
  if (!proof) {
    assert.equal(open,pairs,file);
    return;
  }
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8",timeout:15000}).trim().split(/\s+/);
  assert.deepEqual(answers,proof.expected,file);
  sum.answers+=answers.length;
  let raw;
  if (mutate) {
    raw=withViews(JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20})));
    assert.equal(hash(raw.source),base.digest,file);
    checkDecisions(raw);
    assert.deepEqual(raw.handlers,plan.handlers,file);
  }
  let n=0,confirmed=0;
  for (const view of names) for (const [i,j,tag] of commits) {
    const row=rows[n++],label=file+" "+row.at;
    assert.equal(row.handler,i,label);
    assert.equal(row.route,j,label);
    assert.ok(row.at.startsWith(view+" in "+tag+" "),label);
    if (row.status!=="checked") continue;
    assert.deepEqual(answers.slice(row.answer,row.answer+4),["sat","sat","unsat","unsat"],label);
    confirmed++;
    if (row.terminal) sum.terminal++;
    if (row.text) sum.text++;
    if (!mutate) continue;
    const {shape,fields}=raw.handlers[i].routes[j].views;
    const key=Object.keys(fields).find(k=>(k===view || k.startsWith(view+".")) &&
      !/\.#(?:Some|Ok|Err|as_[^.]+)(?:\.|$)/.test(k));
    assert.ok(key,label);
    const original=fields[key];
    fields[key]=shape[key]==="Bool"?"(not "+original+")":"(+ "+original+" 1)";
    try {
      assert.throws(()=>checkSourceViews(raw),e=>e instanceof CoverageError &&
        e.message.includes(key+" disagrees with the source for "+row.at),label);
      sum.changed++;
    } finally { fields[key]=original; }
  }
  assert.equal(confirmed,checked,file);
}
