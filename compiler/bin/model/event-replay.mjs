// Prove a rule from checked decisions first. Then try its alternatives
// with generated code and independently inspect the SQLite commits.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {eventJobs,eventRule,guard} from "./event-rules.mjs";
import {valueAt} from "./event-values.mjs";
import {optionsMatch} from "./event-options.mjs";
import {and} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat} from "./load.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const limits={...prefixLimits,steps:8,paths:24,perGoal:4,assignments:20,decisions:320,stores:32,rows:8};
const stamp=(digest,r)=>hash(JSON.stringify([digest,r.claim,r.proof?.digest,r.proof?.expected,r.examples,r.complete,r.targets]));
const before=(f,input)=>({input:input.event.payload,now:input.atMs,start:f.context,saved:f.state.value});
const fits=(c,vars)=>!c.condition || matchesCondition(c.condition,vars);

function goals(plan,h,claim) {
  const list=[];
  for (const [i,c] of claim.cells.entries()) {
    const when=guard(h,c,plan.strings);
    const flags=new Set(c.values.flatMap(({value:v})=>v.flag?[v.flag]:[]));
    if (!flags.size) list.push({h,goal:when,target:{i}});
    for (const flag of flags) for (const value of [true,false]) {
      const x=h.vars[flag];
      list.push({h,goal:and([when,value?x:"(not "+x+")"]),target:{i,flag,value}});
    }
  }
  requireThat(list.length<=limits.goals,"Too many alternatives");
  return list;
}

// Unlike a solver model, these are the values the generated code
// consumed, the new stored state and the exact recorded command.
export async function replayEvent(p,path,claim) {
  const end=path.at(-1), prior=path.at(-2).frame;
  const vars=before(prior,end.input);
  const matches=claim.cells.filter(c=>fits(c,vars));
  checkEarly(matches.length===1 && prior.state.tag===claim.state &&
    end.input.event.kind===claim.event,"Event rules missed or overlapped a committed input");
  const [c]=matches;
  const {commits,requests}=await replayEarly(p,path,undefined,{observeExpiry:true});
  const last=commits.at(-1), [step]=last.decisions;
  checkEarly(last.decisions.length===1 && !step.deferred && !step.ignored && end.entries[0]===c.entered &&
    last.state.tag===c.to && end.observation.done===c.terminal &&
    !last.emits.length && step.queued.length===Number(!!c.queue),"Event exit differs from the proved rule");
  if (c.arm) checkEarly(last.timers.length===1 && last.timers[0].name===c.arm.event &&
    last.timers[0].due===end.input.atMs+c.arm.delayMs,"Different alarm after entry");
  else if (c.entered) checkEarly(!last.timers.length,"Unexpected alarm after entry");
  const request=requests.find(r=>r.attemptId===step.queued[0]);
  if (c.queue) checkEarly(request?.kind===c.queue.operation && request.readonly===(c.queue.kind==="read"),
    "Different operation on this exit");
  checkEarly(optionsMatch(c,vars,{saved:last.state.value,sent:request?.payload}),
    "Event rule disagrees on optional result");
  for (const {field,value} of c.values) {
    const actual=field==="timeout" ? request.timeoutMs : field==="safeUntil" ? request.safeUntilMs :
      observed({saved:last.state.value,sent:request?.payload},field);
    checkEarly(actual!==undefined && actual===valueAt(value,vars),"Event rule disagrees on "+field);
  }
  return {index:c.index,inputs:commits.map(x=>x.input),prior:prior.state,context:prior.context,
    state:last.state,timers:last.timers,views:last.views,...request && {request},
    ...last.afterPump && {afterPump:last.afterPump}};
}

async function confirm(plan,p,fresh,h,claim,explored,gaps) {
  const targets=goals(plan,h,claim), found=new Map(), search={explored:{assignments:0}};
  const full=()=>explored.decisions>=limits.decisions || explored.stores>=limits.stores;
  async function visit(steps,target,path=[],frame) {
    const step=steps[path.length], last=path.length===steps.length-1;
    if ((frame?.state.tag??null)!==step.from) return;
    for (const input of inputsFor(p,step,frame,gaps)) {
      if (found.has(target) || full()) return;
      if (input.event && p.machine.inputs.events.has(input.event.kind))
        input.event.eventId="rule-"+path.length;
      if (!valid(p,input)) continue;
      if (last) {
        const vars=before(frame,input);
        if (!fits(claim.cells[target.i],vars) ||
            target.flag && observed(vars,target.flag)!==target.value) continue;
      }
      explored.decisions++;
      let next;
      try { next=decideEarly(p,frame,input); }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (next?.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred) continue;
      const more=[...path,next];
      if (!last) {
        if (next.frame.state.tag===step.to) await visit(steps,target,more,next.frame);
        continue;
      }
      explored.stores++;
      try {
        const run=await replayEvent(fresh,more,claim);
        found.set(target,{target,...run});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  for (const {steps,target} of proposals(plan,targets,search,gaps,limits)) {
    if (full() || found.size===targets.length) break;
    if (!found.has(target)) await visit(steps,target);
  }
  return {examples:[...found.values()],complete:found.size===targets.length,targets:targets.length};
}

export async function eventRules(compiler,file,digest,out) {
  const rows=[],explored={decisions:0,stores:0};
  const report={status:"analyzed",digest,rows,explored,limits,
    scope:"Individual committed caller and timer decisions in the stated version. Values refer to the input, stored state and clock just before the decision.",
    assumptions:"Trust the checked projection, Z3 and runtime. Dispatch needs a live timer. This table cannot establish reachability, delivery, clock accuracy, progress or business intent."};
  try {
    const plan=inductionPlan(compiler,file,digest), jobs=eventJobs(plan);
    if (!jobs.length) return;
    let p,fresh;
    for (const h of jobs) {
      if (rows.length>=limits.rows) { report.truncated=true; break; }
      const row={state:h.from,event:h.event,line:h.line,status:"open"};
      rows.push(row);
      const gaps=new Set();
      try {
        p??=await enforcedProgram(compiler,file);
        const {claim,script,expected}=eventRule(plan,p,h);
        fresh??=await enforcedProgram(compiler,file,p);
        const fileName="event-rule-"+rows.length+".smt2";
        const proof={digest:hash(script),expected};
        if (out) {
          writeFileSync(join(out,fileName),script,{flag:"wx"});
          proof.file=fileName;
        }
        const histories=await confirm(plan,p,fresh,h,claim,explored,gaps);
        Object.assign(row,{status:"proved",claim,proof,...histories});
        proof.evidence=stamp(digest,row);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
      if (gaps.size) row.gaps=[...gaps];
    }
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,185);
    for (const r of rows) r.status="open";
  }
  return report;
}

export function checkedRules(r,digest) {
  if (!digest || r?.digest!==digest || r.status!=="analyzed") return [];
  return r.rows.filter(x=>x.status==="proved" && x.proof?.digest && x.proof.evidence===stamp(digest,x));
}
