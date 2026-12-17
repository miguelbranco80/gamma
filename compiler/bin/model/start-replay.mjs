// Each published case must succeed in its own guarded SQLite create.
// No hypothetical saved state, queued work, claim, pump or delivery.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {starts} from "./decision-model.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {optionsMatch} from "./event-options.mjs";
import {guard} from "./event-rules.mjs";
import {valueAt} from "./event-values.mjs";
import {eventWords} from "./event-words.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat} from "./load.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,solve} from "./source-prefix.mjs";
import {startRule} from "./start-rule.mjs";

const limits={...prefixLimits,steps:1,arguments:16,decisions:64,startMs:"symbolic",preferSmallStart:true};
const stamp=r=>hash(JSON.stringify([r.digest,r.claim,r.proof.digest,r.proof.expected,r.examples]));
const vars=({init,atMs})=>({start:init,now:atMs});
const fits=(c,input)=>!c.condition || matchesCondition(c.condition,vars(input));

function values(part,input,output,request) {
  checkEarly(optionsMatch(part,vars(input),output),"Different optional or enum value at start");
  for (const {field,value} of part.values) {
    const actual=field==="timeout" ? request?.timeoutMs : field==="safeUntil" ? request?.safeUntilMs :
      observed(output,field);
    checkEarly(actual!==undefined && actual===valueAt(value,{...vars(input),sent:request?.payload}),"Different start value for "+field);
  }
}

export async function replayStart(fresh,step,claim) {
  const {input}=step;
  const [cell,other]=claim.cells.filter(c=>fits(c,input));
  checkEarly(input.init && !input.event && cell && !other,"Missing or overlapping start cases");
  const {commits,requests}=await replayEarly(fresh,[step],undefined,{startMs:input.atMs});
  const [{state,decisions,timers,views,emits}]=commits;
  checkEarly(decisions.length===1 && decisions[0].phase==="Init" && step.entries[0] &&
    cell.entered && cell.to===state.tag && cell.terminal===step.observation.done &&
    requests.length===cell.requests.length && (!emits.length || claim.boundary?.emits),
    "Different state or effects at start");
  checkEarly(cell.arm ? timers.length===1 && timers[0].name===cell.arm.event &&
    timers[0].due===input.atMs+cell.arm.delayMs : !timers.length,"Different initial timer");
  values(cell,input,{saved:state.value});
  for (const [i,q] of cell.requests.entries()) {
    const r=requests[i];
    checkEarly(r.attemptId===decisions[0].queued[i] && r.kind===q.queue.operation &&
      r.readonly===(q.queue.kind==="read") && r.status==="Pending" && r.claimGen===0,
      "Changed initial request or order");
    values(q,input,{sent:r.payload},r);
  }
  return {index:cell.index,input,state,views,requests,timers,emits};
}

async function confirm(plan,h,p,fresh,claim,explored,gaps) {
  h=eventWords(plan,h);
  const found=new Map();
  async function visit(input) {
    if (!valid(p,input) || explored.decisions>=limits.decisions) return;
    const c=claim.cells.find(c=>fits(c,input));
    if (!c || found.has(c.index)) return;
    let step;
    explored.decisions++;
    try { step=decideEarly(p,undefined,input); }
    catch (e) {
      if (!(fault(e) || e instanceof ContractError)) throw e;
      gaps.add(e.name);
      return;
    }
    checkEarly(step,"Generated validator refused a typed start");
    const example=await replayStart(fresh,step,claim);
    found.set(example.index,example);
  }
  const targets=claim.cells.map(c=>({h,goal:guard(h,c,plan.strings),target:c.index}));
  for (const {steps} of proposals(plan,targets,{explored},gaps,limits))
    for (const input of inputsFor(p,steps[0],undefined,gaps)) await visit(input);
  if (found.size!==targets.length)
    for (const input of starts([p],limits)) await visit(input);
  const missing=targets.length-found.size;
  requireThat(!missing,"Missing committed SQLite start for "+missing+(missing===1 ? " case" : " cases"));
  return claim.cells.map(c=>found.get(c.index));
}

export async function startRules(compiler,file,digest,out) {
  const gaps=new Set(), explored={assignments:0,decisions:0};
  const report={digest,status:"unverified",explored,limits,
    scope:"Fresh starts that commit. Start fields include init-only arguments. Assumes the checked projection, Z3 and runtime.",
    assumptions:"No guarantee of admission, successful evaluation, delivery or later effects. Views and host emissions are examples only."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    if (!plan.handlers.some(h=>h.from===null && h.routes.length>1)) return;
    requireThat(digest===plan.digest,"Missing start digest");
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest,"Changed start build");
    report.status="open";
    const {h,claim,script,expected}=startRule(plan,p);
    const fresh=await enforcedProgram(compiler,file,p);
    const examples=await confirm(plan,h,p,fresh,claim,explored,gaps);
    requireThat(solve(script,limits)===expected.join("\n"),"Incomplete start proof");
    const proof={digest:hash(script),expected};
    if (out) {
      proof.file="start-rule.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    Object.assign(report,{status:"proved",claim,examples,proof});
    proof.evidence=stamp(report);
  } catch (e) {
    if (e instanceof RequestMismatch) report.status="disagreement";
    report.error=e.message.slice(0,160);
  }
  if (gaps.size) report.gaps=[...gaps];
  return report;
}

export function checkedStart(r,digest) {
  if (!digest || r?.digest!==digest || r.status!=="proved" || !r.proof?.digest ||
    r.proof.evidence!==stamp(r) || !r.claim?.cells?.length ||
    r.examples?.length!==r.claim.cells.length || !r.claim.cells.every((c,i)=>c.index===r.examples[i]?.index)) return;
  return r;
}
