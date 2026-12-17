// Certify the ordered list at one decision. A guard can reject the whole
// transaction, so every requested combination needs its own SQLite commit.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {evaluate} from "./decision-rule.mjs";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {requestChecks} from "./event-admission.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {transferExamples} from "./event-deferred.mjs";
import {multipleAdmission} from "./event-multiple-admission.mjs";
import {multipleProof} from "./event-multiple-proof.mjs";
import {optionsMatch} from "./event-options.mjs";
import {alarmEvidence,deferredTrial,eventTransaction} from "./event-transaction.mjs";
import {valueAt} from "./event-values.mjs";
import {eventSamples} from "./event-words.mjs";
import {and} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const limits={...prefixLimits,steps:8,perGoal:8,paths:32,assignments:24,decisions:320,stores:32,rows:8};
const stamp=(digest,r)=>hash(JSON.stringify([digest,r.state,r.event,r.line,r.claim,r.proof.digest,
  r.proof.expected,r.proof.file,r.complete,r.targets,r.examples,r.replays,r.admission]));
const before=(prior,context,input,now)=>({saved:prior.value,start:context,input:input.payload,now});
function maskAt(c,vars) {
  return c.requests.reduce((mask,{when},i)=>{
    const active=when ? evaluate(["and",...when],vars) : true;
    check(typeof active==="boolean","Missing request activation input");
    return active ? mask|(1<<i) : mask;
  },0);
}

export async function replayMultiple(p,path,claim,mask,position=0) {
  const [c]=claim.cells;
  check(same(eventBoundary(p).boundary,claim.boundary),"Changed event boundary");
  const {commits,selected,batch,requests}=await eventTransaction(p,path,position,{validation:claim.boundary?.guarded});
  const {prior,context,input,atMs,n,step,out}=selected, last=commits.at(-1);
  const vars=before(prior,context,input,atMs), next=step.state;
  check(prior.tag===claim.state && input.kind===claim.event && !!input.timerId===claim.timer &&
    !step.ignored && !step.deferred && out.entered===c.entered && next.tag===c.to &&
    p.machine.terminalTags.has(next.tag)===c.terminal,"Different multiple-request exit");
  const alarmSource=alarmEvidence(claim,selected,commits,path);
  const [alarm]=out.timers;
  check(out.timers.length===Number(!!c.arm) && (!c.arm || !alarm.absolute &&
    alarm.name===c.arm.event && alarm.delayMs===c.arm.delayMs),"Different entry alarm");
  const region=claim.activations.find(a=>a.mask===mask);
  check(maskAt(c,vars)===mask && region?.typed && !claim.freshExcluded.includes(mask) &&
    region.sites.length===step.queued.length,"Different request activation");
  const result={saved:next.value};
  check(optionsMatch({options:c.options},vars,result) &&
    c.tags.every(({field,tag})=>observed(result,field)?.tag===tag),"Different saved option or constructor");
  function verify(values,command) {
    for (const {field,value} of values) {
      const actual=field==="timeout" ? command.timeoutMs : field==="safeUntil" ? command.safeUntilMs :
        observed({...result,sent:command?.payload},field);
      check(actual!==undefined && actual===valueAt(value,vars),"Different committed value of "+field);
    }
  }
  verify(c.values);
  const sent=region.sites.map((site,i)=>{
    const q=c.requests[site], command=requests.find(row=>row.attemptId===step.queued[i]);
    check(command?.kind===q.operation && command.readonly===(q.kind==="read") &&
      (command.safeUntilMs!==null)===q.values.some(v=>v.field==="safeUntil"),"Different ordered request");
    verify(q.values,command);
    return command;
  });
  return {index:0,mask,inputs:commits.map(x=>x.input),prior,context,decision:n,batch,requests:sent,
    state:last.state,timers:last.timers,views:last.views,...alarmSource};
}

async function histories(plan,p,fresh,{claim,targets},explored,gaps) {
  requireThat(targets.length,"No combination available for a fresh SQLite example");
  const [c]=claim.cells, found=new Map(), paths=[], replays=[];
  const full=()=>explored.decisions>=limits.decisions || explored.stores>=limits.stores;
  async function visit(steps,target,path=[]) {
    const step=steps[path.length], frame=path.at(-1)?.frame, last=path.length===steps.length-1;
    if ((frame?.state.tag??null)!==step.from) return;
    for (const input of eventSamples(plan,step,frame,inputsFor(p,step,frame,gaps))) {
      if (full() || found.has(target)) return;
      if (p.machine.inputs.events.has(input.event?.kind)) input.event.eventId="multiple-"+path.length;
      if (!valid(p,input)) continue;
      if (last && maskAt(c,before(frame.state,frame.context,input.event,input.atMs))!==target) continue;
      explored.decisions++;
      let next;
      try { next=decideEarly(p,frame,input); }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!next || next.steps[0].ignored || next.steps[0].deferred) continue;
      const more=[...path,next];
      if (!last) {
        if (next.frame.state.tag===step.to) await visit(steps,target,more);
        continue;
      }
      explored.stores++;
      try {
        found.set(target,await replayMultiple(fresh,more,claim,target));
        paths.push(more);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  // Try to distinguish replacement from retention, including the clock.
  // Always keep the original goals for programs that require equality.
  const hints=c.arm && c.to===claim.state && !claim.timer ? targets.slice(0,limits.goals-targets.length).map(t=>{
    const {shape,vars}=t.h;
    const changed=Object.keys(shape).filter(k=>k.startsWith("input.") &&
      shape["saved"+k.slice(5)]===shape[k]).map(k=>"(distinct "+vars[k]+" "+vars["saved"+k.slice(5)]+")");
    return {...t,goal:and([t.goal,"(> "+vars.now+" 0)",...changed])};
  }) : [];
  // The default zero can already fail an argument assertion. Keep
  // the original masks and also try a value that reaches the sends.
  const {h}=targets[0];
  const fields=h.sites.filter(s=>s.kind==="value" && s.safe &&
    h.routes[0].sends.some(q=>s.label.startsWith(q.operation+".")));
  if (fields.length) for (const t of targets.slice(0,limits.goals-targets.length-hints.length))
    hints.push({...t,goal:and([t.goal,...fields.map(s=>"(=> "+s.when+" "+s.safe+")")])});
  const search={explored:{assignments:0}};
  if (!claim.outside) for (const {steps,target} of proposals(plan,[...hints,...targets],search,gaps,limits)) {
    if (!found.has(target)) await visit(steps,target);
    if (found.size===targets.length || full()) break;
  }
  await transferExamples(plan,p,claim,targets,{bounds:limits,explored,gaps,found,replays,
    matches:(target,vars)=>maskAt(c,vars)===target,
    replay:(path,target,position)=>replayMultiple(fresh,path,claim,target,position)});
  const missing=targets.filter(t=>!found.has(t.target));
  requireThat(!missing.length,"No joint SQLite commit found for mask(s) "+missing.map(t=>t.target).join(", "));
  const examples=[...found.values()];
  if (claim.boundary?.deferred.length) for (const [i,path] of paths.entries()) {
    const trial=deferredTrial(p,claim,path,paths,()=>{
      requireThat(!full(),"Multiple-request FIFO budget exhausted");
      explored.decisions++;
    });
    if (!trial) continue;
    requireThat(!full(),"Multiple-request store budget exhausted");
    explored.stores++;
    replays.push({example:i,...await replayMultiple(fresh,trial.path,claim,examples[i].mask,trial.position)});
  }
  return {examples,targets:targets.length,complete:true,...replays.length && {replays}};
}

export async function eventMultiple(compiler,file,digest,out) {
  const rows=[], explored={decisions:0,stores:0};
  const report={status:"analyzed",digest,rows,explored,limits,
    scope:"Ordered active requests, timing and saved values at one committed caller or alarm decision. A deferred alarm keeps its fired ID and due time. Later FIFO replays can change the state and requests. Fresh exclusions apply only from init in this version, without migration or restored state.",
    assumptions:"Trust the checked projection, Z3 and runtime. An admission proof, where present, covers the payload and immutable context checks of active requests built on fresh runs, excluding migration and restoration. Other checks, evaluation errors or later FIFO decisions can still prevent commit. Emissions are sampled. No delivery or progress guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const jobs=plan.handlers.filter(h=>h.routes.length===1 && h.routes[0].sends.length>1 &&
      (plan.callers.includes(h.event) || plan.timers.some(t=>t.event===h.event)));
    if (!jobs.length) return;
    const p=await enforcedProgram(compiler,file), fresh=await enforcedProgram(compiler,file,p);
    const guarded=new Set(p.layout.rules?.filter(g=>!g.reply && !g.from).map(g=>g.operation));
    let checks;
    for (const h of jobs) {
      if (rows.length>=limits.rows) { report.truncated=true; break; }
      const row={state:h.from,event:h.event,line:h.line,status:"open"};
      rows.push(row);
      const gaps=new Set();
      try {
        const rule=multipleProof(plan,p,h);
        const samples=await histories(plan,p,fresh,rule,explored,gaps);
        const proof={digest:hash(rule.script),expected:rule.expected};
        if (out) {
          proof.file="event-multiple-"+rows.length+".smt2";
          writeFileSync(join(out,proof.file),rule.script,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",claim:rule.claim,proof,...samples});
        // A successful example for each combination is independent
        // of the stronger question about *all* valid decisions.
        if (h.routes[0].sends.some(s=>guarded.has(s.operation))) try {
          checks??=requestChecks(compiler,file,plan);
          row.admission=await multipleAdmission(plan,p,h,checks,samples,out,rows.length,fresh,
            (frame,input)=>maskAt(rule.claim.cells[0],before(frame.state,frame.context,input.event,input.atMs)));
        } catch (e) {
          if (e instanceof RequestMismatch) throw e;
          row.admission={status:"open",reason:e.message.slice(0,180)};
        }
        proof.evidence=stamp(digest,row);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
        if (gaps.size) row.gaps=[...gaps];
      }
    }
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,185);
    for (const row of rows) {
      row.status="open";
      if (row.admission) row.admission={status:"open",reason:report.error};
    }
  }
  return report;
}

export function checkedJointRefusals(report,digest) {
  return checkedMultiple(report,digest).flatMap(({state,event,admission})=>
    admission?.status==="refused" ? admission.refusals.map(refusal=>({state,event,refusal})) : []);
}

export function checkedMultiple(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return [];
  return report.rows.filter(r=>r.status==="proved" && r.proof?.digest && r.proof.evidence===stamp(digest,r) &&
    r.complete && r.examples.length===r.targets && r.examples.every(e=>e.batch));
}
