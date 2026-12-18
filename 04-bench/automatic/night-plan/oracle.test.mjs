import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {audit} from "./oracle.mjs";

test("NightPlan checks the write, decision and scheduler’s own row separately",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"night-plan-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rows=await audit(dir);
  assert.equal(rows.filter(x=>x.mode==="crash").length,77);
  const count=(xs,key)=>xs.filter(x=>x[key]).length;
  const grouped=Map.groupBy(rows,x=>x.name);
  const counts={};
  for (const [name,runs] of grouped) {
    const cases=runs.filter(x=>x.item!=="concealed");
    counts[name]=["wrongWrite","badDecision","wrongOutcome","missedGoal"].map(k=>count(cases,k));
    const hidden=runs.filter(x=>x.item==="concealed");
    assert.equal(hidden.length,3);
    // E rejects the exact duration on the direct path, by accident
    // also hiding the false answer about the scheduler's filter.
    assert.equal(count(hidden,"wrongOutcome"),name==="e"?2:3);
  }
  assert.deepEqual(counts,{
    main:[0,0,0,0],a:[0,2,2,2],b:[0,3,3,3],c:[0,0,0,0],
    d:[30,0,0,12],e:[0,3,3,3],f:[0,2,2,2]
  });
});
