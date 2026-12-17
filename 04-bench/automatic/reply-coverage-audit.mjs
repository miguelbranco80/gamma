// Replay the component checks independently of the CLI's presentation.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {replyInventory} from "../../compiler/bin/model/reply-inventory.mjs";
import {replyTaskReads} from "../../compiler/bin/model/reply-task-reads.mjs";
import {replyHelpers} from "../../compiler/bin/model/reply-helpers.mjs";
import {replyLocalReads} from "../../compiler/bin/model/reply-local-reads.mjs";
import {replyVariants} from "../../compiler/bin/model/reply-variants.mjs";
import {resolve} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {replyAssignments} from "../../compiler/bin/model/reply-assignments.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies,coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {checkedAnswers} from "../../compiler/bin/model/read-answers.mjs";
import {probeRead} from "../../compiler/bin/model/read-formula.mjs";
import {checkedReads,readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {readResults} from "../../compiler/bin/model/read-results.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const args=process.argv.slice(2);
assert(args.length && new Set(args).size===args.length,"supply different Gamma sources");
const sum={programs:args.length};
const whole={programs:0,views:0,proved:0,values:0,formulas:0,examples:0,arms:0,closed:0,scripts:0,checks:0,answered:0,covered:0,reads:0,coveredReads:0};
for (const file of args) {
  const plan=inductionPlan(gamma,file);
  const p=await enforcedProgram(gamma,file);
  const e={replyTables:await replyTables(gamma,file,plan.digest,plan)};
  e.replyAssignments=await replyAssignments(gamma,file,plan.digest,plan,e.replyTables);
  const types=new Map(plan.replySchema.types);
  const hasVariant=replyInventory(plan,p).fields.some(f=>types.get(f.type)===null);
  const isTask=p.machine.local?.role==="task";
  if (hasVariant || isTask) {
    const {projection}=JSON.parse(execFileSync(gamma,["verify",file,"--automatic","--json"],
      {encoding:"utf8",maxBuffer:16<<20}));
    if (hasVariant) e.replyVariants=await replyVariants(gamma,file,plan.digest,projection);
    if (isTask) {
      e.replyTaskReads=await replyTaskReads(gamma,file,plan.digest,projection);
      e.replyLocalReads=await replyLocalReads(gamma,file,plan.digest,projection);
    }
  }
  e.replyHelpers=await replyHelpers(gamma,file,plan.digest);
  e.readSafety=await readSafety(gamma,file,plan.digest);
  e.remoteRules=await remoteRules(gamma,file,plan.digest,undefined,e);
  for (const report of Object.values(e)) if (report) assert.equal(report.status,"analyzed",file+" · "+report.error);
  const r=countReplies(plan,p,JSON.parse(JSON.stringify(e)));
  const lines=coverageLines(JSON.parse(JSON.stringify(r)),plan.digest);
  const declared=Object.keys(p.views);
  if (declared.length) {
    whole.programs++;
    const n=Object.keys(p.layout.states[p.machine.version]).length;
    whole.views+=declared.length;
    whole.arms+=n*declared.length;
    const reads=JSON.parse(JSON.stringify(e.readSafety));
    const valid=checkedReads(reads,plan.digest);
    const results=readResults(reads,r,plan.digest);
    assert.ok(results,file+" · "+reads.error);
    assert.deepEqual([...results.views,...results.open.map(x=>x.view)].sort(),declared.sort());
    assert.equal(results.states,n);
    whole.proved+=valid.length;
    for (const v of checkedAnswers(reads,plan.digest)) {
      whole.values++;
      for (const {state,evidence:{formula,probes}} of v.arms) {
        whole.formulas++;
        whole.examples+=probes.count;
        assert.deepEqual(probeRead(p,v.view,state,formula),probes);
      }
    }
    for (const v of valid) for (const arm of v.arms) {
      whole.closed++;
      whole.checks+=arm.evidence.checks;
      if (arm.proof) whole.scripts++;
    }
    for (const o of results.open) console.log("   open read",file,o.view,o.reason);
    if (results.replies) {
      const q=results.replies;
      assert.equal(q.questions,r.totals.rows);
      assert.equal(q.answers,r.totals.rows-r.totals.open);
      whole.answered+=q.answers;
      whole.covered+=q.covered;
      whole.reads+=q.reads;
      whole.coveredReads+=q.coveredReads;
    }
  }
  const {rows,table,assignment,constant,partition,variant,fresh,task,helper,local,open}=r.totals;
  assert.equal(rows,table+assignment+constant+partition+variant+fresh+task+helper+local+open+(r.totals.composed??0));
  assert.equal(rows,new Set(r.answers.map(a=>[a.state,a.event,a.field].join(" "))).size);
  assert.equal(lines.length>0,rows>0);
  if (rows) console.log(file,rows-open,"of",rows,JSON.stringify(r.totals));
  for (const {state,event,field,method,reason} of r.answers) if (method==="open")
    console.log("   ",state,event,field,reason);
  for (const [key,n] of Object.entries(r.totals)) sum[key]=(sum[key]??0)+n;
}
console.log(JSON.stringify({whole}));
console.log(JSON.stringify(sum));
