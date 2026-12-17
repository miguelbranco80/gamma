// Count decision cases, individual displayed copies and fresh replays separately.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {replyAssignments,assignmentSummary,checkedAssignments} from "../../compiler/bin/model/reply-assignments.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const stats={programs:0,candidates:0,proved:0,open:0,examples:0,cases:0,copies:0,
  optional:0,controls:0,publicChanges:0,reboots:0};
const args=process.argv.slice(2), hints=args[0]!=="--without-hints";
if (!hints) args.shift();
assert(args.length && new Set(args).size===args.length,"supply different Gamma sources");
for (const file of args) {
  stats.programs++;
  const plan=inductionPlan(gamma,file);
  const tables=hints ? await replyTables(gamma,file,plan.digest,plan) : undefined;
  const report=await replyAssignments(gamma,file,plan.digest,plan,tables);
  if (!report) continue;
  stats.candidates++;
  assert.equal(report.status,"analyzed",file+" · "+report.error);
  const checked=checkedAssignments(JSON.parse(JSON.stringify(report)),plan.digest);
  assert.equal(checked.length,report.rows.filter(r=>r.status==="proved").length);
  stats.proved+=checked.length;
  console.log(file);
  for (const row of report.rows) if (row.status!=="proved") {
    stats.open++;
    console.log("  Open",row.state,row.event,row.reason);
  }
  for (const row of checked) {
    stats.examples+=row.examples.length;
    stats.cases+=row.claim.cells.length;
    stats.controls+=row.examples.filter(e=>e.change).length;
    stats.publicChanges+=row.examples.filter(e=>e.publicChange).length;
    stats.reboots+=row.examples.filter(e=>e.reboots.length).length;
    stats.copies+=row.copies.flat().length;
    stats.optional+=row.copies.flat().filter(x=>x.some).length;
  }
  for (const line of assignmentSummary(report,plan.digest)) console.log("  "+line);
}
console.log(JSON.stringify(stats));
