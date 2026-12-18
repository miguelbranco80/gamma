// Private bridge for gamma verify. Accept the checked compiler snapshot on
// stdin. No report is read back as input. File-based replay must build
// exactly the same code before it can supply a failure or admission proof.
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkedInductionPlan,induct} from "./induction.mjs";
import {checkOpening,checkedClosure,checkReached} from "./blocked-exits.mjs";
import {expressionReplay} from "./expression-replay.mjs";
import {evaluationSummary} from "./evaluation-summary.mjs";
import {guardCalculations,includeRuleChecks} from "./guard-calculations.mjs";

const [compiler,file,n,root]=process.argv.slice(2);
const count=Number(n);
if (!Number.isSafeInteger(count) || count<0) throw Error("Missing rule inventory");
const dir=root && join(root,"evaluations");
let facts,run,plan,targets;
try {
  const input=JSON.parse(readFileSync(0,"utf8"));
  if (dir) mkdirSync(dir);
  targets=input.targets;
  plan=checkedInductionPlan(input.plan,undefined,{guardOut:dir,keepGuardSource:true,keepAssignmentSource:true});
  facts=induct(plan,dir,{evaluationsOnly:true});
  run=await expressionReplay(compiler,file,facts,dir);
} catch (e) {
  facts={status:"unverified",error:e.message};
}
const decisions=evaluationSummary(facts,run);
const rules=decisions.digest && await guardCalculations(compiler,file,decisions.digest,dir,count,facts);
const report=includeRuleChecks(decisions,rules,count);
// A single failure takes priority. Otherwise the exit proof can rule
// out progress even when the concrete search never got to the timer.
// Rust decides whether a declared formula requires a change of state.
const opening=report.status==="incomplete" ? await checkOpening(compiler,file,facts,dir) : undefined;
const initial=checkedClosure(opening,report.digest);
const reached=!initial && report.status==="incomplete" && targets?.length ?
  await checkReached(compiler,file,facts,dir,plan,targets) : undefined;
const closed=initial??checkedClosure(reached,report.digest,true);
if (dir) report.archive="evaluations/checks.json";
const extra=[];
if (closed) {
  const evidence=reached??opening;
  const proof=evidence.proof.digest;
  report.blockedExit={state:closed.state,proof};
  report.summary+=" "+evidence.closed.claim;
  extra.push(closed.state,proof);
  if (reached) {
    report.blockedExit.prefix=reached.prefix.digest;
    report.blockedExit.states=reached.prefix.trace.map(s=>s.state.tag);
    extra.push(reached.prefix.digest,report.blockedExit.states.join(","));
  }
}
if (dir) {
  const proof={summary:report,facts,run,...initial?{opening}:{},...reached?{reached}:{}};
  writeFileSync(join(dir,"checks.json"),JSON.stringify(proof)+"\n",{flag:"wx"});
}
const line=report.first?.line??0;
console.log([report.status,line,report.summary,JSON.stringify(report),...extra].join("\t"));
