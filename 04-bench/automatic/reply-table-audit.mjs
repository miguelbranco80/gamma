// Exercise the table checker directly on a named set of programs. This
// probe does not run TLC or change the verdict of a full review.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { checkedTables,replyTables } from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const programs=process.argv.slice(2);
assert(programs.length,"pass one or more Gamma sources");
const totals={programs:programs.length,candidates:0,withProof:0,tables:0,histories:0,open:0};
const gaps=new Map();
for (const file of programs) {
  const plan=inductionPlan(gamma,file);
  const report=await replyTables(gamma,file,plan.digest,plan);
  if (!report) continue;
  assert.equal(report.status,"analyzed",file+" · "+report.error);
  totals.candidates++;
  const claims=checkedTables(JSON.parse(JSON.stringify(report)),plan.digest);
  assert.equal(claims.length,report.rows.filter(r=>r.status==="proved").length);
  totals.withProof+=Number(claims.length>0);
  totals.tables+=claims.length;
  for (const row of report.rows) {
    if (row.status==="proved") totals.histories+=row.samples.length;
    else {
      totals.open++;
      gaps.set(row.reason,(gaps.get(row.reason)??0)+1);
    }
    console.log(file,row.state,row.operation,[row.field.view,...row.field.to].join("."),row.status,row.reason??"");
  }
  if (report.truncated) console.log(file,"row limit reached");
}
console.log(JSON.stringify({totals,gaps:Object.fromEntries(gaps)}));
