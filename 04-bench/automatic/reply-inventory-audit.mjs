// Count every public field against every declared answer in each waiting
// state, including unsupported and unhandled cases. Decide what to count
// before asking for any of the automatically proposed tables.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {replyInventory} from "../../compiler/bin/model/reply-inventory.mjs";
import {checkedTables,replyTables} from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const args=process.argv.slice(2);
assert(args.length && new Set(args).size===args.length,"supply different Gamma sources");
const sum={programs:args.length,withViews:0,withReplies:0,withBoth:0,views:0,fields:0,inputs:0,
  inputsWithoutViews:0,pairs:0,groups:0,rows:0,local:0,ignored:0,missing:0,unsupported:0,
  proposed:0,tables:0,tableRows:0};
const key=({state,operation,field:f})=>JSON.stringify([state,operation,f.view,...f.to]);
for (const file of args) {
  const plan=inductionPlan(gamma,file);
  const p=await enforcedProgram(gamma,file);
  const {inputs,fields,rows,gaps}=replyInventory(plan,p);
  const groups=Map.groupBy(rows,key);
  sum.withViews+=Number(fields.length>0);
  sum.withReplies+=Number(inputs.length>0);
  sum.withBoth+=Number(rows.length>0);
  sum.views+=plan.replySchema.views.length;
  sum.fields+=fields.length;
  sum.inputs+=inputs.length;
  if (!fields.length) sum.inputsWithoutViews+=inputs.length;
  sum.pairs+=new Set(inputs.map(r=>JSON.stringify([r.state,r.operation]))).size;
  sum.groups+=groups.size;
  sum.rows+=rows.length;
  sum.local+=rows.filter(r=>r.mode==="local").length;
  sum.unsupported+=rows.filter(r=>r.field.unsupported).length;
  sum.ignored+=rows.filter(r=>r.handling==="ignore").length;
  sum.missing+=rows.filter(r=>r.handling==="missing").length;
  const report=await replyTables(gamma,file,plan.digest,plan);
  if (report) assert.equal(report.status,"analyzed",file+" · "+report.error);
  const tables=checkedTables(report,plan.digest);
  const jobs=report?.rows??[];
  const proposed=new Set(jobs.map(key));
  assert.equal(proposed.size,jobs.length,file);
  for (const k of proposed) assert(groups.has(k),file+" proposed an unlisted field "+k);
  assert.equal(tables.length,jobs.filter(r=>r.status==="proved").length,file);
  sum.proposed+=jobs.length;
  sum.tables+=tables.length;
  let covered=0;
  for (const table of tables) {
    const group=groups.get(key(table));
    assert.deepEqual(table.entries.map(e=>[e.event,e.line]).sort(),
      group.map(r=>[r.event,r.line]).sort(),file+" · "+key(table));
    assert(group.every(r=>r.handling==="on" && !r.field.unsupported));
    covered+=group.length;
  }
  sum.tableRows+=covered;
  console.log(file,"· tables",tables.length+"/"+groups.size,"· rows",covered+"/"+rows.length,...gaps);
}
console.log(JSON.stringify(sum));
