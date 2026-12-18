// Private bridge for gamma verify. Accept the checked compiler snapshot on
// stdin. No report is read back as input. File-based replay must build
// exactly the same code before it can supply a failure or admission proof.
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkedInductionPlan,induct} from "./induction.mjs";
import {expressionReplay} from "./expression-replay.mjs";
import {evaluationSummary} from "./evaluation-summary.mjs";
import {guardCalculations,includeRuleChecks} from "./guard-calculations.mjs";

const [compiler,file,n,root]=process.argv.slice(2);
const count=Number(n);
if (!Number.isSafeInteger(count) || count<0) throw Error("Missing rule inventory");
const dir=root && join(root,"evaluations");
let facts,run;
try {
  const input=JSON.parse(readFileSync(0,"utf8"));
  if (dir) mkdirSync(dir);
  const plan=checkedInductionPlan(input,undefined,{guardOut:dir});
  facts=induct(plan,dir,{evaluationsOnly:true});
  run=await expressionReplay(compiler,file,facts,dir);
} catch (e) {
  facts={status:"unverified",error:e.message};
}
const decisions=evaluationSummary(facts,run);
const rules=decisions.digest && await guardCalculations(compiler,file,decisions.digest,dir,count,facts);
const report=includeRuleChecks(decisions,rules,count);
if (dir) {
  const proof={summary:report,facts,run};
  report.archive="evaluations/checks.json";
  writeFileSync(join(dir,"checks.json"),JSON.stringify(proof)+"\n",{flag:"wx"});
}
const line=report.first?.line??0;
console.log([report.status,line,report.summary,JSON.stringify(report)].join("\t"));
