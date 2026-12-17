// Prove a rule from checked decisions first. Then try its alternatives
// with generated code and independently inspect the SQLite commits.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {evaluate,matchesRule} from "./decision-rule.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {inspectActivations} from "./event-activation-run.mjs";
import {admissionQuery,branchConflict,requestChecks,singleCandidates} from "./event-admission.mjs";
import {alarmSamples,callerPreference,callerSamples,eventBoundary} from "./event-boundary.mjs";
import {calculationExample,calculationTerm} from "./event-calculations.mjs";
import {recordPreference} from "./event-record-choice.mjs";
import {calculationMatches} from "./shared-calculation.mjs";
import {splitDisagreement,splitMatches} from "./split-replay.mjs";
import {bandMatches,bandPreference} from "./result-bands.mjs";
import {observedOutcome,outcomeTerms,outcomePreference} from "./calculated-outcomes.mjs";
import {transferExamples} from "./event-deferred.mjs";
import {jointAdmission,jointTrial} from "./event-requests.mjs";
import {confirmRefusal,refusalStamp} from "./event-refusal.mjs";
import {previousWork,trackWork} from "./event-work.mjs";
import {alarmEvidence,deferredExample,deferredTrial,eventTransaction} from "./event-transaction.mjs";
import {savedExamples,savedPreference} from "./event-witnesses.mjs";
import {eventSamples,eventWords} from "./event-words.mjs";
import {eventJobs,eventRule,guard} from "./event-rules.mjs";
import {valueAt} from "./event-values.mjs";
import {optionsMatch} from "./event-options.mjs";
import {and} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {inputEffects} from "./input-effect.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";
import {writers} from "./source-writers.mjs";

const limits={...prefixLimits,steps:8,paths:24,perGoal:4,assignments:20,decisions:320,stores:32,rows:8};
const stamp=(digest,r)=>hash(JSON.stringify([digest,r.state,r.event,r.line,r.claim,r.proof?.digest,r.proof?.expected,r.examples,r.complete,r.targets,r.replays]));
const before=(f,input)=>({input:input.event.payload,now:input.atMs,start:f.context,saved:f.state.value});
const fits=(c,vars)=>!c.condition || matchesCondition(c.condition,vars);

function goals(plan,h,claim,questions) {
  const list=[];
  const prefer=claim.timer?undefined:callerPreference(plan,h,claim);
  const distinct=claim.timer || claim.boundary?undefined:savedPreference(plan,h);
  for (const [i,c] of claim.cells.entries()) {
    const when=guard(h,c,plan.strings);
    const flags=new Set(c.values.flatMap(({value:v})=>v.flag?[v.flag]:[]));
    if (c.calculation) for (const [part,{rule}] of c.calculation.cases.entries()) {
      const test=calculationTerm(h,rule,plan.strings);
      const record=c.calculation.record;
      list.push({h,goal:and([when,test]),target:{i,part},prefer:record && recordPreference(h,record,rule)});
    }
    if (c.outcomes) {
      const r=h.routes[c.index], {field,values}=c.outcomes;
      const preference=outcomePreference(c,r);
      for (const [n,term] of outcomeTerms(c,r,plan.strings).entries()) {
        const prefer=questions?.get(i)?.term??bandPreference(c,r,values[n])??preference;
        list.push({h,goal:and([when,term]),target:{i,outcome:{field,value:values[n]}},prefer});
      }
    } else if (!flags.size && !c.calculation) list.push({h,goal:when,target:{i},prefer:questions?.get(i)?.term??prefer?.(c)??distinct?.(when)});
    for (const flag of flags) for (const value of [true,false]) {
      const x=h.vars[flag];
      list.push({h,goal:and([when,value?x:"(not "+x+")"]),target:{i,flag,value}});
    }
  }
  requireThat(list.length<=limits.goals,"Too many alternatives");
  return list;
}

function trials(plan,h,claim,targets) {
  if (claim.boundary || !(claim.timer && h.routes.length===1 || claim.cells.some(c=>c.calculation))) return targets;
  const extra=[];
  for (const t of targets) {
    const c=claim.cells[t.target.i];
    // Give a stay or a re-entry a chance to change an existing deadline.
    const hint=c.to===h.from && plan.entryTimers.some(x=>x.state===h.from) ? "(> "+h.vars.now+" 0)" :
      calculationExample(h,c,plan.strings,t.target.part);
    if (hint && extra.length+targets.length<limits.assignments) extra.push({...t,goal:and([t.goal,hint])});
  }
  return [...extra,...targets];
}

// Compare the selected decision with the rule and keep the state,
// views and active timers at transaction end separately.
export async function replayEvent(p,path,claim,position=0,explored) {
  checkEarly(same(eventBoundary(p).boundary,claim.boundary),"Changed decision boundary");
  if (claim.taskStop) {
    const {replayTaskStop}=await import("./event-task-stop.mjs");
    return replayTaskStop(p,path,claim,position);
  }
  const end=path.at(-1), previous=path.at(-2).frame;
  const watch=trackWork(claim,previous);
  const {commits,requests,selected,batch}=claim.boundary ?
    await eventTransaction(p,path,position,{validation:true}) : await replayEarly(p,path,undefined,{observeExpiry:true,onCommit:watch?.onCommit});
  const last=commits.at(-1), step=last.decisions[position];
  checkEarly(selected || last.decisions.length===1 && position===0,"Unexpected replay");
  const prior=selected?.prior??previous.state, context=selected?.context??previous.context;
  const input=selected ? {event:selected.input,atMs:selected.atMs} : end.input;
  const vars=before({state:prior,context},input);
  const matches=claim.cells.filter(c=>fits(c,vars));
  checkEarly(matches.length===1 && prior.tag===claim.state &&
    input.event.kind===claim.event,"Event rules missed or overlapped a committed input");
  const [c]=matches, next=step.state;
  if (c.calculation) {
    const selected=c.calculation.cases.filter(x=>matchesRule(x.rule,vars));
    checkEarly(selected.length===1 && evaluate(c.calculation.test,vars)===selected[0].take,
      "Calculation missed, overlapped or selected a different value");
  }
  checkEarly(!step.deferred && !step.ignored && end.entries[position]===c.entered &&
    next.tag===c.to && p.machine.terminalTags.has(next.tag)===c.terminal &&
    (!last.emits.length || claim.boundary?.emits) && step.queued.length===Number(!!c.queue),"Event exit differs from the proved rule");
  if (selected) {
    const timers=selected.out.timers;
    checkEarly(selected.out.entered===c.entered && timers.length===Number(!!c.arm) &&
      (!c.arm || !timers[0].absolute && timers[0].name===c.arm.event && timers[0].delayMs===c.arm.delayMs),
      "Different entry or alarm in decision");
  } else if (c.arm) checkEarly(last.timers.length===1 && last.timers[0].name===c.arm.event &&
    last.timers[0].due===input.atMs+c.arm.delayMs,"Different alarm after entry");
  else if (c.entered) checkEarly(!last.timers.length,"Unexpected alarm after entry");
  const request=requests.find(r=>r.attemptId===step.queued[0]);
  if (c.queue) checkEarly(request?.kind===c.queue.operation && request.readonly===(c.queue.kind==="read"),
    "Different operation on this exit");
  if (c.queue) checkEarly((request.safeUntilMs!==null)===(c.values.some(v=>v.field==="safeUntil") ||
    c.unknown.includes("safeUntil")),"Different cutoff on this exit");
  checkEarly(optionsMatch(c,vars,{saved:next.value,sent:request?.payload}),
    "Event rule disagrees on optional result");
  if (c.equations) checkEarly(calculationMatches(c.equations,vars,next.value),
    "Event rule disagrees on calculated result");
  for (const {field,value} of c.values) {
    const actual=field==="timeout" ? request.timeoutMs : field==="safeUntil" ? request.safeUntilMs :
      observed({saved:next.value,sent:request?.payload},field);
    checkEarly(actual!==undefined && actual===valueAt(value,{...vars,sent:request?.payload}),"Event rule disagrees on "+field);
  }
  if (c.split) checkEarly(splitMatches(c.split,vars,next.value),"Stored amounts differ from the optimal split");
  if (c.bands) checkEarly(bandMatches(c,next.value),"Stored label disagrees with the result range");
  const work=await previousWork(p,path,watch,commits,c,explored);
  return {index:c.index,inputs:commits.map(x=>x.input),prior,context,...work && {work},
    state:last.state,timers:last.timers,views:last.views,...request && {request},
    ...selected && {decision:selected.n,batch,...alarmEvidence(claim,selected,commits,path)},
    ...last.afterPump && {afterPump:last.afterPump}};
}

// A later choice can depend on a saved payload. Among equally short
// prefixes, try creating it before spending the path budget on stays
// that leave it absent. This ordering affects only sample generation.
function preferPresent(plan,h) {
  const tags=Object.keys(h.slots).filter(k=>k.startsWith("saved.") && k.endsWith(".#isSome"));
  if (!tags.length) return plan;
  const sets=r=>r?.to===h.from && tags.some(k=>r.updates[k]==="true");
  const handlers=plan.handlers.map(row=>({...row,routes:row.routes.toSorted((a,b)=>sets(b)-sets(a))}));
  return {...plan,handlers:handlers.sort((a,b)=>sets(b.routes[0])-sets(a.routes[0]))};
}

async function confirm(plan,p,verified,h,claim,explored,gaps,questions) {
  // Direct refusals have one target. An ordinary one-exit handler can
  // still select several request values, including a plain Boolean flag.
  const single=!!claim.group || h.routes.length===1 && !!claim.boundary;
  const targets=single ? [{h,goal:claim.active??h.routes[0].when,target:{i:0}}] : goals(plan,eventWords(plan,h),claim,questions);
  const found=new Map(), search={explored:{assignments:0}};
  const paths=[], blocked=new Map();
  const full=()=>explored.decisions>=limits.decisions || explored.stores>=limits.stores || single && blocked.size>0;
  const matches=(target,vars)=>fits(claim.cells[target.i],vars) &&
    (target.part===undefined || matchesRule(claim.cells[target.i].calculation.cases[target.part].rule,vars)) &&
    (!target.flag || observed(vars,target.flag)===target.value);
  async function visit(steps,target,path=[],frame) {
    const step=steps[path.length], last=path.length===steps.length-1;
    if ((frame?.state.tag??null)!==step.from) return;
    const seeds=eventSamples(plan,step,frame,inputsFor(p,step,frame,gaps));
    const delayed=last && claim.boundary && claim.timer && {start:frame.context,saved:frame.state.value};
    // Retain same-clock pairs for order comparisons. A one-exit
    // admission trial stops at its first refusal, so keep its clock too.
    const inputs=last && !claim.timer && !single && h.ambient.clock && frame.timers.length &&
      !path.some(s=>s.input.event?.kind===step.event) ?
      callerSamples(seeds,h,frame,limits.elapsedMs) : alarmSamples(seeds,h,delayed,limits.elapsedMs);
    for (const input of inputs) {
      if (found.has(target) || full()) return;
      if (input.event && p.machine.inputs.events.has(input.event.kind))
        input.event.eventId="rule-"+path.length;
      if (!valid(p,input)) continue;
      if (last && !matches(target,before(frame,input))) continue;
      explored.decisions++;
      let next;
      try {
        if (last && claim.group) {
          const trial=jointTrial(p,frame,input,claim.group,claim.matches);
          if (trial) blocked.set(target,{path,input,...trial});
          continue;
        }
        next=decideEarly(p,frame,input);
      }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        if (last && !claim.group && !claim.timer && e instanceof ContractError && !blocked.has(target))
          blocked.set(target,{path,input,rule:p.checks.failure(e)});
        gaps.add(e.name);
        continue;
      }
      if (next?.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred) continue;
      const more=[...path,next];
      if (!last) {
        if (next.frame.state.tag===step.to) await visit(steps,target,more,next.frame);
        continue;
      }
      if (!observedOutcome(target,next.frame.state)) continue;
      explored.stores++;
      try {
        const run=await replayEvent(await verified(),more,claim,0,explored);
        checkEarly(observedOutcome(target,run.state),"Different calculated result in SQLite");
        checkEarly(run.index===claim.cells[target.i].index,"Direct input reached a different branch");
        const question=questions?.get(target.i);
        if (question) {
          const vars=before({state:run.prior,context:run.context},run.inputs.at(-1));
          const comparison=splitDisagreement(question,vars,run.state.value);
          if (comparison) run.comparison=comparison;
        }
        found.set(target,{target,...run});
        paths.push(more);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  const bounds=claim.boundary ? {...limits,perGoal:Math.max(limits.perGoal,Math.floor(limits.paths/targets.length))}:limits;
  const ordered=preferPresent(plan,h);
  if (!claim.outside) for (const {steps,target} of proposals(ordered,writers(ordered,trials(plan,h,claim,targets)),search,gaps,bounds)) {
    if (full() || found.size===targets.length) break;
    if (!found.has(target)) await visit(steps,target);
    if (claim.boundary && claim.timer && found.has(target))
      for (const t of targets) if (!found.has(t.target) && !full()) await visit(steps,t.target);
  }
  // The first pass can already combine several saved-field writers.
  // Distinguish "no fallback needed" from missing search accounting.
  const primary=explored.primary??={paths:0,assignments:0};
  primary.paths+=search.explored.paths??0;
  primary.assignments+=search.explored.assignments;
  explored.saved??={paths:0,assignments:0};
  // Keep refusals, local peers and FIFO histories on their own paths.
  if (found.size<targets.length && !full() && !blocked.size && !claim.group &&
      !claim.outside && !claim.taskStop && !claim.boundary?.deferred.length) {
    const missing=targets.filter(t=>!found.has(t.target));
    for (const {steps,target} of savedExamples(ordered,missing,bounds,explored,gaps)) {
      if (!found.has(target)) await visit(steps,target);
      if (full() || found.size===targets.length) break;
    }
  }
  const replays=[];
  await transferExamples(plan,p,claim,targets,{bounds,explored,gaps,found,replays,matches,
    replay:async (path,target,position)=>({target,...await replayEvent(await verified(),path,claim,position)})});
  const examples=[...found.values()], complete=found.size===targets.length;
  if (claim.boundary) {
    // Several exits can call the same operation. An unproved refusal
    // on one exit must not hide a universal conflict on a later one.
    const refused=new Map();
    for (const {target} of targets) {
      if (explored.stores>=limits.stores) break;
      const index=claim.cells[target.i].index;
      if (!found.has(target) && blocked.has(target) && !refused.has(index)) {
        explored.stores++;
        refused.set(index,await confirmRefusal(await verified(),blocked.get(target)));
      }
    }
    if (refused.size) return {refused};
    requireThat(complete,claim.outside ? "Missing committed replay from a deferred alarm. Found "+
      examples.length+" of "+targets.length+" requested examples." :
      single ? "No matching refusal reached from a fresh start" :
      "Missing committed examples under runtime guards or deferred work");
    if (claim.boundary.deferred.length) for (const [i,path] of paths.entries()) {
      const trial=deferredTrial(p,claim,path,paths,()=>{
        requireThat(!full(),"FIFO example budget exhausted");
        explored.decisions++;
      });
      if (!trial) continue;
      requireThat(explored.stores<limits.stores,"FIFO store budget exhausted");
      explored.stores++;
      const run=await replayEvent(await verified(),trial.path,claim,trial.position);
      replays.push(deferredExample(examples,i,run));
    }
  }
  return {examples,complete,targets:targets.length,...replays.length && {replays}};
}

// One exit has no choice to explain. Keep its guard coverage separate
// from the branch table and give it a separate bounded search budget.
async function inspectSingles(report,plan,p,verified,candidates,checks,out) {
  const guarded=new Set(p.layout.rules.filter(r=>!r.reply && !r.from).map(r=>r.operation));
  const jobs=candidates.filter(h=>h.routes[0].sends.some(s=>guarded.has(s.operation)));
  if (!jobs.length) return;
  const rows=report.singleExits=[];
  const explored=report.singleExplored={candidates:jobs.length,decisions:0,stores:0};
  for (const h of jobs) {
    if (rows.length>=limits.rows) { explored.truncated=true; break; }
    const sends=h.routes[0].sends.map(({operation,line})=>({operation,line}));
    const row={state:h.from,event:h.event,line:h.line,status:"open",sends};
    rows.push(row);
    const gaps=new Set();
    try {
      const partition=sends.length===1 && eventRule(plan,p,h);
      const question=partition ? admissionQuery(p,plan,h,partition,0,checks()) : jointAdmission(p,plan,h,checks());
      if (question.reason) { row.reason=question.reason; continue; }
      const histories=await confirm(plan,p,verified,h,partition?.claim??question.claim,explored,gaps);
      checkEarly(!histories.complete,"SQLite admitted a request the proof excluded");
      const refusal=histories.refused?.get(0);
      requireThat(refusal,"No confirmed refusal from a fresh start");
      refusal.conflict=question.confirm(refusal,out,"single-"+rows.length);
      row.status="conflict";
      row.refusal=refusal;
      row.refusalEvidence=refusalStamp(plan.digest,row);
      row.reason=question.claim?.group ? "These requests cannot pass their guards together" :
        "No typed request passes all guards on this exit";
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      row.reason=e.message.slice(0,180);
    }
    if (gaps.size) row.gaps=[...gaps];
  }
}

// The focused analyses need choices and guard failures only. A full
// review also covers each remaining one-exit caller or timer, with a
// separate budget so it cannot displace a choice or a refused request.
export async function eventRules(compiler,file,digest,out,{direct=false,peer}={}) {
  const rows=[],explored={decisions:0,stores:0};
  const report={status:"analyzed",digest,rows,explored,limits,
    scope:"Each caller or timer decision in a committed transaction. Values use the input, state and clock at that decision. Later FIFO replays may change the state and retire its requests or timers before commit.",
    assumptions:"Trust the checked projection, Z3 and runtime. A firing requires a live timer. FIFO replay uses its original ID and due time at the new decision clock. Runtime guards can block the transaction. Emissions are compared on examples only. This table cannot establish reachability, delivery, clock accuracy, progress or business intent."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true}), jobs=eventJobs(plan);
    let model,fresh,raw;
    const program=()=>model??=enforcedProgram(compiler,file);
    const verified=async()=>fresh??=enforcedProgram(compiler,file,await program());
    const checks=()=>raw??=requestChecks(compiler,file,plan);
    let linked;
    async function bound() {
      if (!linked) {
        const {beforeHandoff}=await import("./scripted-peer.mjs");
        linked=await beforeHandoff(compiler,file,await verified(),peer);
        report.writer=linked.info.local.writer.compiled;
      }
      return linked;
    }
    async function inspect(h,list,work,prefix) {
      const row={state:h.from,event:h.event,line:h.line,status:"open"};
      list.push(row);
      const gaps=new Set();
      try {
        const p=await program();
        const partition=eventRule(plan,p,h);
        const {claim,script,expected}=partition;
        const histories=await confirm(plan,p,claim.taskStop?bound:verified,h,claim,work,gaps,partition.questions);
        if (claim.taskStop) requireThat(histories.complete && histories.examples.length,"No linked task example");
        if (histories.refused && list!==rows) {
          // Guard failures on a one-exit request have a separate
          // admission check. A refusal cannot witness a committed step.
          row.reason="No admission on the tried path";
        } else if (histories.refused) {
          for (const [index,refusal] of histories.refused) {
            try {
              const conflict=branchConflict(compiler,file,p,plan,h,partition,index,refusal,out,rows.length,checks);
              if (conflict) refusal.conflict=conflict;
            } catch (e) { gaps.add(e.message.slice(0,140)); }
          }
          const [first,...rest]=[...histories.refused.values()].sort((a,b)=>Number(!!b.conflict)-Number(!!a.conflict));
          row.refusal=first;
          if (rest.length) row.additionalRefusals=rest;
          row.refusalEvidence=refusalStamp(digest,row);
          row.reason=first.conflict ? "No typed request passes all guards on this exit" :
            "A caller trial was rejected by "+first.rule.name;
        } else {
          const proof={digest:hash(script),expected};
          if (out) {
            proof.file=prefix+list.length+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          Object.assign(row,{status:"proved",claim,proof,...histories});
          proof.evidence=stamp(digest,row);
          if (direct) {
            const effects=await inputEffects(plan,p,verified,h,row,out);
            if (effects) row.inputEffects=effects;
          }
        }
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
      if (gaps.size) row.gaps=[...gaps];
    }
    for (const h of jobs) {
      if (rows.length>=limits.rows) { report.truncated=true; break; }
      await inspect(h,rows,explored,"event-rule-");
    }
    const candidates=singleCandidates(plan,checks);
    if (candidates.length) await inspectSingles(report,plan,await program(),verified,candidates,checks,out);
    if (jobs.length || report.singleExits)
      await inspectActivations(report,plan,program,verified,checks,out,confirm);
    if (direct) {
      const others=plan.handlers.filter(h=>!jobs.includes(h) && h.routes.length===1 &&
        h.routes[0].sends.length<=1 && (plan.callers.includes(h.event) ||
          plan.timers.some(t=>t.event===h.event)));
      if (others.length) {
        report.direct=[];
        report.directExplored={decisions:0,stores:0};
        for (const h of others) {
          if (report.direct.length>=limits.rows) { report.directTruncated=true; break; }
          await inspect(h,report.direct,report.directExplored,"event-direct-");
        }
      }
    }
    if (!jobs.length && !report.singleExits && !report.direct) return;
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,185);
    for (const r of [...rows,...(report.direct??[]),...(report.singleExits??[])]) r.status="open";
  }
  return report;
}

export function checkedRules(r,digest,{direct=false}={}) {
  if (!digest || r?.digest!==digest || r.status!=="analyzed") return [];
  return (direct ? [...r.rows,...(r.direct??[])] : r.rows).filter(x=>x.status==="proved" && x.proof?.digest && x.proof.evidence===stamp(digest,x) &&
    (x.claim.taskStop ? r.writer && x.complete && x.examples.length===x.targets &&
      x.examples.length && x.examples.every(e=>e.caller?.writer===r.writer) :
      !x.claim.boundary || x.complete && x.examples.length===x.targets && x.examples.every(e=>e.batch)));
}
