import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {replyAssignments} from "../../compiler/bin/model/reply-assignments.mjs";
import {countReplies,coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const race=readFileSync(join(import.meta.dirname,"../sprint/packet/baseline.gamma"),"utf8");
async function check(t,source=race) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file), {digest}=plan;
  const p=await enforcedProgram(gamma,file);
  const tables=await replyTables(gamma,file,digest,plan);
  const saved=await replyAssignments(gamma,file,digest,plan,tables);
  return {file,dir,plan,p,digest,tables,saved,measure:(a=tables,b=saved)=>
    countReplies(plan,p,{replyTables:a,replyAssignments:b})};
}

test("receipt, status and both numbers are twelve questions even before any proof",async t=>{
  const {measure,digest,tables,saved}=await check(t);
  const before=measure(null,null), partial=measure(tables,null), all=measure();
  assert.deepEqual(before.totals,{fields:3,inputs:4,groups:3,complete:0,
    rows:12,table:0,assignment:0,constant:9,partition:0,variant:0,fresh:0,task:0,helper:0,local:0,open:3});
  assert.equal(partial.totals.table,4);
  assert.equal(partial.totals.open,2);
  assert.deepEqual(partial.answers.filter(a=>a.method==="open").map(r=>r.field),["v1.attempt","v1.millis"]);
  assert.deepEqual(all.totals,{fields:3,inputs:4,groups:3,complete:3,
    rows:12,table:4,assignment:2,constant:6,partition:0,variant:0,fresh:0,task:0,helper:0,local:0,open:0});
  const recovered=JSON.parse(JSON.stringify(all));
  assert.equal(coverageLines(recovered,digest).length,1);
  assert.deepEqual(coverageLines(recovered,"other"),[]);
  recovered.answers.pop();
  assert.deepEqual(coverageLines(recovered,digest),[]);
  const row=all.answers.find(r=>r.field==="v1.attempt" && r.event==="Board.post::Saved");
  assert.deepEqual(row.cases.map(c=>c.value??c.to),["Posted",0]);
  saved.rows[0].examples[0].views.v1.attempt=13;
  assert.deepEqual(measure().totals,partial.totals);
  tables.rows[0].proof.evidence="changed";
  assert.deepEqual(measure().totals,before.totals);
});

test("lost copies and an earlier commit cannot create fresh evidence",async t=>{
  const {plan,measure}=await check(t);
  // Leave the success copy intact and change only the fallback display.
  plan.viewConstants.find(c=>c.state==="CheckDesk" && c.to[0]==="attempt").value=8;
  assert.throws(()=>measure(),/Different literal.*v1.attempt/);
  const pay=join(import.meta.dirname,"../exp2-payout/payout.gamma");
  const source=inductionPlan(gamma,pay);
  const p=await enforcedProgram(gamma,pay);
  const r=countReplies(source,p,{});
  const pass=r.answers.find(a=>a.event==="Checks.run_budget::Pass");
  assert.equal(pass.method,"open");
  assert.match(pass.reason,/deferred Approve/);
});

test("a proved split can give a second literal answer, while a single example cannot",async t=>{
  const {measure,tables}=await check(t,race.replace("attempt: s.attempt","attempt: 1"));
  assert.equal(measure().totals.open,0,"the wrong constant can also be fully described");
  const status=tables.rows.filter(r=>r.field.to[0]==="status");
  const count=measure({...tables,rows:status},null);
  const at=count.answers.find(a=>a.field==="v1.attempt" && a.event==="Board.post::Saved");
  assert.equal(at.method,"partition");
  assert.equal(at.via,"v1.status");
  assert.deepEqual(new Set(at.cases.map(c=>c.value)),new Set([0,1]));
  const r=measure(null,null);
  assert.equal(r.answers.find(a=>a.event===at.event && a.field===at.field).method,"open");
});

test("a CLI report uses the same scope and names each answer",t=>{
  const {dir,file}=fixture(t,race);
  const out=join(dir,"inspection");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8"});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const lines=coverageLines(e.replyCoverage,e.currentInduction.digest);
  assert.equal(lines.length,1);
  assert(text.includes(lines[0]),text);
  assert.match(lines[0],/12 questions.*4 by table.*2 by assignment.*6 by source literals.*0 open/);
});
