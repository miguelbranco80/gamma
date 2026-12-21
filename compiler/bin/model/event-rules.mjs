// Derive a complete partition of the exits of one caller or timer
// decision. Use the exact route index, since two exits entering the
// same state may update different values or send different commands.
import { isolated as query } from "../core/solver.mjs";
import { and, or } from "./induction-logic.mjs";
import {checkedExits} from "./decision-coverage.mjs";
import {fieldType} from "./decision-rule.mjs";
import { requireThat, same } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { conditionalParts, conditionTerm } from "./reply-conditions.mjs";
import {remoteBoundary} from "./remote-fifo.mjs";
import {freshDomain,remoteSites} from "./remote-domain.mjs";
import {alarmSources,eventBoundary} from "./event-boundary.mjs";
import {branchReads,eventWords} from "./event-words.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { cutoffError, cutoffValue } from "./date-equation.mjs";
import { computed, formulaErrors } from "./event-formulas.mjs";
import { calculations, equationError } from "./shared-calculation.mjs";
import { selectSplit, splitError, splitHeader } from "./split-proof.mjs";
import { outcomeTerms, suggestOutcomes } from "./calculated-outcomes.mjs";
import { bandError, resultBands } from "./result-bands.mjs";
import { calculation, calculationProof, conditionalRequest } from "./event-calculations.mjs";
import { suggestValues, valueTerm } from "./event-values.mjs";
import { checkOptions, fixedTags, optionErrors, optionRead, optionRoots, optionTests, readErrors, selection, suggestOptions } from "./event-options.mjs";

const limits={bytes:2<<20,branches:8,values:48,requests:4};
const no=x=>"(not "+x+")";
const once=xs=>xs.length===1 ? xs[0] : "(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
const sorted=xs=>[...xs].sort();
export const guard=(h,c,strings)=>c.condition ? conditionTerm(h,c.condition,strings) : "true";

// For a guarded choice, "otherwise" hides the distinction between any
// mismatch and every mismatch. Name both branches of the inner test.
// These are proposals. proveCases checks each new guard independently
// against the source exit, including the formerly implicit default.
function explicitChoice(h,parts) {
  if (parts.length!==3) return parts;
  const [first,next,last]=parts, a=first.condition?.all, b=next.condition?.all;
  if (a?.length!==1 || !(b?.length>=3) || !same(last.condition?.otherwise,[a,b]) ||
      [a[0],...b].some(t=>t.left.includes("#") || t.right?.includes("#"))) return parts;
  const inverse={"==":"!=","!=":"==","<":">=","<=":">",">":"<=",">=":"<"};
  const other={...a[0],op:inverse[a[0].op]};
  const rest=b.filter(t=>!same(t,other));
  if (rest.length!==b.length-1) return parts;
  const field=k=>["field",k,fieldType(h,k)];
  const atom=t=>[({"==":"=","!=":"distinct"})[t.op]??t.op,field(t.left),t.right?field(t.right):t.literal];
  const test=["and",...rest.map(atom)];
  const entry=({to},...rule)=>({to,condition:{rule}});
  return [entry(first,atom(a[0])),entry(next,atom(other),test),entry(last,atom(other),["not",test])]
    .sort((x,y)=>x.to-y.to);
}

export function eventJobs(plan) {
  const timer=h=>plan.timers.some(t=>t.event===h.event);
  const forks=plan.handlers.filter(h=>h.routes.length>1 && (plan.callers.includes(h.event) || timer(h)));
  // Preserve the existing branch budget first. A timer can queue a
  // different calculation even when it has just one possible exit.
  const extra=plan.handlers.filter(h=>h.routes.length===1 && h.routes[0].sends.length===1 &&
    h.routes[0].sends[0].when==="true" && (timer(h) || plan.callers.includes(h.event) && conditionalRequest(plan,h)));
  return [...forks,...extra];
}

function inventory(plan,p,h,reply=false,standalone=false) {
  const m=p.machine, states=m.source.states, from=states[h.from];
  requireThat(plan.digest && p.info.digest===plan.digest && !plan.gaps.length &&
    plan.handlers.filter(k=>k.from===h.from && k.event===h.event).length===1 &&
    from?.on[h.event]===h.line && h.domain && h.valid,"Incomplete handler inventory");
  const stop=!reply && m.local?.role==="task" && m.source.task && m.inputs.events.has(h.event) &&
    h.routes.length===1 && h.routes[0].entered && m.terminalTags.has(h.routes[0].to) &&
    !h.routes[0].sends.length && Object.values(states).every(s=>!s.defer.length);
  requireThat((!m.local || stop) && !m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel,
    "Local, keyed, bound or cancelled work");
  const timer=m.inputs.timers.has(h.event), caller=m.inputs.events.has(h.event);
  let input=p.layout.events[h.event];
  if (reply) {
    const [operation,tag]=h.event.split("::"), op=p.layout.operations[operation];
    requireThat(m.inputs.replies.has(h.event) && !timer && !caller && ["read","write"].includes(op?.mode) &&
      Object.hasOwn(op.replies,tag) && (standalone || Object.values(states).every(s=>!s.defer.length)),
      "Expected a remote reply without deferred replay");
    input=op.replies[tag];
  } else requireThat(timer!==caller && (timer || plan.callers.includes(h.event)),"Unsupported event");
  requireThat(h.routes.length<=limits.branches,"Unsupported event");
  // A timer can be declared on a state with no entry instruction.
  // Check every declaration, but require an arm exactly at entries.
  const declared=new Map(plan.timers.map(t=>[t.state,t]));
  const entered=new Set(checkedExits(plan).filter(r=>r.entered).map(r=>r.to));
  const timers=new Map(plan.entryTimers.map(t=>[t.state,t]));
  requireThat(declared.size===plan.timers.length && timers.size===plan.entryTimers.length &&
    same(new Set(plan.timers.map(t=>t.event)),m.inputs.timers) &&
    same(sorted(Object.keys(states).filter(s=>states[s].timer)),sorted(declared.keys())) &&
    same(sorted([...entered].filter(s=>declared.has(s))),sorted(timers.keys())) &&
    plan.entryTimers.every(t=>same(t,declared.get(t.state))) &&
    plan.timers.every(t=>states[t.state].timer===t.event && Number.isSafeInteger(t.delayMs) && t.delayMs>=0),
    "Different timer inventory");
  for (const r of h.routes) {
    const dest=plan.states.find(s=>s.tag===r.to);
    requireThat(dest && dest.terminal===m.terminalTags.has(r.to) && (dest.terminal || Object.hasOwn(states,r.to)) &&
      (r.entered || r.to===h.from) && r.when &&
      !r.localReplies.length && r.sends.length<=(standalone?limits.requests:1) &&
      r.sends.every(s=>["read","write"].includes(s.kind) && p.layout.operations[s.operation]?.mode===s.kind &&
        (s.when==="true" || standalone && h.routes.length===1 && r.when==="true" && s.when)),
      "Unsupported destination, conditional send or overlapping effects");
    if (r.sends.length>1 || r.sends.some(s=>s.when!=="true")) requireThat(r.sends.every(s=>!Object.keys(s.slots).length &&
      same(sorted(Object.keys(s.shape)),sorted(Object.keys(s.fields)))),"Incomplete scalar request group");
  }
  return {timer,timers,omitted:checkOptions(plan,p,h,input,standalone)};
}

// A partial account of assigned fields is explicit. In particular an
// unsupported expression cannot look like an instruction to keep a value.
const site=({operation,kind,line})=>({operation,kind,line});
function active(r,sites) {
  if (!r.sends.some(s=>s.when!=="true")) {
    requireThat(!sites,"Unexpected request mask");
    return r;
  }
  requireThat(Array.isArray(sites) && sites.every((k,i)=>Number.isSafeInteger(k) && r.sends[k] &&
    (!i || sites[i-1]<k)),"Missing or reordered conditional requests");
  return {...r,sends:sites.map(k=>r.sends[k])};
}
function describe(plan,h,r,read,timers,omitted,calculate) {
  const dest=plan.states.find(s=>s.tag===r.to), many=r.sends.length>1;
  const values=[], unknown=[...omitted];
  function suggest(field,type,term,list=values) {
    const x=read(term,type) ?? optionRead(h,term,type) ?? calculate(r,term,type);
    if (x) list.push({field,type,value:x});
    else unknown.push(field);
  }
  for (const [field,t] of Object.entries(dest.shape)) suggest(field,t,r.updates[field]);
  const requests=r.sends.map(s=>{
    const list=many?[]:values;
    for (const [field,t] of Object.entries(s.shape)) suggest(field,t,s.fields[field],list);
    if (s.kind!=="local") suggest("timeout","Duration",s.timeout,list);
    if (s.safeUntil!==undefined) suggest("safeUntil","Instant",s.safeUntil,list);
    return {...site(s),...many && {values:list}};
  });
  const options=suggestOptions(dest,h,r,unknown,read),tags=fixedTags(dest,r,h,plan.strings);
  const count=options.reduce((n,o)=>n+(o.values?.length??1),0);
  const constructors=tags.reduce((n,t)=>n+(t.values?.length??1),0);
  const sent=requests.reduce((n,q)=>n+(q.values?.length??0),0);
  requireThat(!many || !unknown.length,"Incomplete assignments on a multiple-request exit");
  requireThat(values.length+unknown.length+count+constructors+sent<=limits.values,"Oversized event result");
  const alarm=r.entered ? timers.get(r.to) : undefined;
  return {to:r.to,entered:r.entered,terminal:dest.terminal,line:r.line,
    ...(alarm && {arm:{event:alarm.event,delayMs:alarm.delayMs}}),
    ...many ? {requests} : requests.length && {queue:requests[0]},values,unknown,
    ...(options.length && {options}),...(tags.length && {tags})};
}

function actual(r,s,k) {
  if (k==="timeout" || k==="safeUntil") return s?.[k];
  return k.startsWith("sent.") ? s?.fields[k] : r.updates[k];
}

// Check the proposed public rules without trusting proposal order,
// simplification, sample values or optimizer results.
export function proveCases(plan,h,cells,omitted=new Map(),local) {
  h=eventWords(plan,h);
  for (const c of cells) optionTests(h,c.condition);
  const terms=cells.map(c=>guard(h,c,plan.strings)), paths=h.routes.map(r=>r.when);
  const wrong=[no(once(terms)),no(once(paths))], live=[];
  for (const [i,c] of cells.entries()) {
    const original=h.routes[c.index];
    requireThat(original && (!c.sites || h.event?.includes("::")),"Changed event exit");
    const r=active(original,c.sites), many=r.sends.length>1, s=many?undefined:r.sends[0];
    requireThat(r && r.to===c.to && r.entered===c.entered && r.line===c.line &&
      same(s && site(s),c.queue) && (many ? h.event?.includes("::") && c.requests?.length===r.sends.length &&
        !c.selection && !c.calculation && !c.unknown.length : !c.requests),"Changed event exit");
    const state=plan.states.find(x=>x.tag===r.to);
    const alarm=r.entered && plan.entryTimers.find(x=>x.state===r.to);
    requireThat(state && c.terminal===state.terminal && c.arm?.event===(alarm || {}).event &&
      c.arm?.delayMs===(alarm || {}).delayMs,"Changed terminal or alarm");
    const fields={...state.shape,...s?.shape,...s && s.kind!=="local" && {timeout:"Duration"},
      ...s?.safeUntil!==undefined && {safeUntil:"Instant"}};
    const roots=optionRoots({...state.slots,...s?.slots});
    const pick=c.selection && selection(state,h,r);
    requireThat(!c.selection || (pick && same(pick.claim,c.selection)),"Changed event selection");
    const known=[...c.values.map(v=>v.field),...(pick?.fields ?? [])];
    const hidden=omitted.get(original) ?? [];
    const differences=[no(r.when),...optionErrors(state,h,r,c,{strings:plan.strings})];
    if (c.split) {
      requireThat(c.equations,"Missing underlying calculation");
      differences.push(splitError(plan,h,r,state,c.split));
    }
    if (c.equations) {
      requireThat(c.terminal && c.entered && plan.callers.includes(h.event) && h.from!==null &&
        !c.queue && !c.requests && !c.options && !c.tags && !c.selection && !hidden.length &&
        !c.unknown.length && !Object.keys(h.slots).length && !Object.keys(state.slots).length,
        "Expected a complete terminal calculation");
      const remaining=Object.fromEntries(Object.entries(fields).filter(([k])=>!known.includes(k)));
      differences.push(equationError(h,r,remaining,plan.strings,c.equations));
      known.push(...Object.keys(remaining));
    }
    requireThat(hidden.every(k=>c.unknown.includes(k)) &&
      same(sorted([...Object.keys(fields),...hidden]),sorted([...c.unknown.filter(k=>!roots.includes(k)),...known])) &&
      c.values.every(v=>v.type===fields[v.field]),"Missing or mistyped assignment");
    if (c.sites) for (const [j,s] of original.sends.entries())
      differences.push(c.sites.includes(j)?no(s.when):s.when);
    if (r.localReplies.length || r.localAnswers || c.reply) {
      requireThat(local,"Missing local answer proof");
      differences.push(...local.errors(h,r,c));
    }
    requireThat(!c.outcomes || c.equations && !c.calculation,"Unexpected result alternatives");
    const tests=c.calculation ? calculationProof(h,c,plan.strings,differences) :
      c.outcomes ? outcomeTerms(c,r,plan.strings) : [];
    if (c.bands) {
      requireThat(c.outcomes,"Missing result labels");
      differences.push(bandError(c,r,tests));
    }
    if (tests.length) {
      differences.push(no(once(tests)));
      for (const test of tests) live.push({line:c.line,term:and([terms[i],test])});
    } else live.push({line:c.line,term:terms[i]});
    if (pick) differences.push(pick.bad);
    function assignment(s,{field,type,value}) {
      const term=actual(r,s,field);
      requireThat(term,"Missing field on this exit");
      if (value.date) {
        requireThat(field==="safeUntil" && s && type==="Instant","Wrong cutoff field");
        differences.push(cutoffError(s,value));
      } else if (value.formula) differences.push(...formulaErrors(h,plan.strings,value,type,term));
      else if (value.key?.includes(".#Some") || value.key?.includes(".#as_"))
        differences.push(...readErrors(h,value,type,term));
      else differences.push("(distinct "+term+" "+valueTerm(value,type,h,plan.strings)+")");
    }
    for (const v of c.values) assignment(s,v);
    // The same operation can occur twice, with identical field names.
    // Match the source ordinal before comparing any request equation.
    if (many) for (const [j,send] of r.sends.entries()) {
      const {values,...header}=c.requests[j];
      const fields={...send.shape,timeout:"Duration",...send.safeUntil!==undefined && {safeUntil:"Instant"}};
      requireThat((send.when==="true" || c.sites) && !Object.keys(send.slots).length && same(header,site(send)) &&
        same(Object.entries(fields),values.map(v=>[v.field,v.type])),"Changed request order or assignments");
      for (const v of values) assignment(send,v);
    }
    wrong.push(and([terms[i],or(differences)]));
  }
  const alternative=cells.some(c=>c.split) ? "; Can any other pair of integers improve the result?\n"+splitHeader : "";
  const head=plan.smt+alternative+"; "+(h.from===null ? "init" : h.from+" on "+h.event)+" L"+h.line+"\n; "+
    Object.entries(h.vars).map(([k,v])=>k+"="+v).join(" ")+"\n(assert "+and([h.domain,h.valid])+")\n";
  // An exit can disappear during simplification. Ask the solver about
  // its original condition separately, in the same checked domain.
  const excluded=h.routes.flatMap((r,index)=>cells.some(c=>c.index===index)?[]:[{index,line:r.line}]);
  const script=head+live.map(({line,term})=>"; L"+line+"\n"+query(term)).join("")+
    excluded.map(({index,line})=>"; Excluded exit "+index+" L"+line+" possible?\n"+query(paths[index])).join("")+
    "; Uncovered, overlapping, wrong exit or mismatched assignment?\n"+query(or(wrong));
  const expected=[...live.map(()=>"sat"),...excluded.map(()=>"unsat"),"unsat"];
  requireThat(solve(script,limits)===expected.join("\n"),"Incomplete or conflicting event rule");
  return {script,expected,...excluded.length && {excluded}};
}

export function eventRule(plan,p,h) {
  const result=decisionCases(plan,p,h,inventory(plan,p,h));
  if (result.excluded) result.claim.excluded=result.excluded;
  if (p.machine.local) result.claim.taskStop=p.machine.local.operation;
  return result;
}

export function remoteRule(plan,p,h,refine,{standalone=false,admission}={}) {
  if (standalone) requireThat(same(h,plan.handlers.find(k=>k.from===h.from && k.event===h.event)),
    "Changed remote handler");
  const inputs=inventory(plan,p,h,true,standalone);
  // Decision effects can differ from the end of a FIFO transaction.
  const fifo=standalone && remoteBoundary(plan,p,h);
  // An incoming guard can narrow this decision only. First prove
  // pending flags over the unmodified graph, including earlier replies
  // to this same operation. Never narrow the induction hypotheses.
  const domain=standalone && freshDomain(plan,h,limits);
  let selected=domain?.handler??h;
  if (admission) {
    requireThat(standalone && admission.plan.digest===plan.digest && admission.plan.smt.startsWith(plan.smt)
      && same({...admission.handler,valid:h.valid},h),"Different admitted decision");
    selected={...selected,valid:and([selected.valid,admission.handler.valid])};
  }
  const scope=admission?{...plan,smt:admission.plan.smt,strings:admission.plan.strings}:plan;
  const result=decisionCases(scope,p,selected,{...inputs,refine,variableDivisors:standalone});
  if (domain) {
    result.claim.fresh=domain.fresh;
    result.script=plan.smt+domain.proof+"(reset)\n"+result.script;
    result.expected.unshift(...domain.expected);
    requireThat(solve(result.script,limits)===result.expected.join("\n"),"Incomplete fresh reply proof");
  }
  if (result.claim.cells.some(c=>c.sites)) result.claim.requestSites=h.routes[0].sends.map(site);
  if (fifo) result.claim.fifo=fifo;
  return result;
}

// Callers supply their independently checked handler and effects.
export function decisionCases(plan,p,h,{timer,timers,omitted,refine,variableDivisors,local}) {
  const original=h;
  h=eventWords(plan,h);
  const used=dependencies(plan.smt)(h,h.routes.map(r=>r.when));
  const check=(terms,alternatives=false)=>{
    if (!terms.length) return [];
    const head=plan.smt+(alternatives===true?splitHeader:"");
    const answers=solve(head+"(assert "+and([h.domain,h.valid])+")\n"+terms.map(query).join(""),limits).split("\n");
    requireThat(answers.length===terms.length && answers.every(x=>x==="sat" || x==="unsat"),"Incomplete event proposals");
    return answers.map(x=>x==="sat");
  };
  const distinct={...h,routes:h.routes.map((r,i)=>({...r,to:i}))};
  const conditional=h.routes.some(r=>r.sends.some(s=>s.when!=="true"));
  const parts=conditional ? remoteSites(plan,h,check) :
    h.routes.length===1 && h.routes[0].when==="true" ? [{to:0}] : conditionalParts(plan,distinct,used,check);
  const read=suggestValues(plan,h), calculate=computed(plan,h,check,variableDivisors);
  const scope=eventBoundary(p,(h.from===null && h.event===null || !!local) && p.machine.local?.role==="writer");
  const choices=plan.callers.includes(h.event) ? explicitChoice(h,parts) : parts;
  const cells=choices.map(({to:index,condition,sites})=>{
    const original=h.routes[index], route=active(original,sites);
    const values=scope.boundary ? branchReads(h,route,read,check) : read;
    return {index,...condition && {condition},...sites && {sites},
      ...describe(plan,h,route,values,timers,omitted.get(original),calculate)};
  });
  for (const cell of cells) {
    const r=active(h.routes[cell.index],cell.sites), pick=selection(plan.states.find(s=>s.tag===r.to),h,r);
    if (!refine && !scope.boundary && !local && !omitted.get(h.routes[cell.index])?.length)
      calculations(plan,h,r,cell,plan.states.find(s=>s.tag===r.to),check);
    const update=h.routes.length===1 && !cell.entered && plan.callers.includes(h.event);
    if (!refine && h.from!==null && !scope.boundary && (cell.queue || update)) {
      const choice=calculation(h,cell,plan.strings,r.when,check,p);
      if (choice) cell.calculation=choice;
    }
    if (cell.unknown.includes("safeUntil")) {
      const value=cutoffValue(r,check);
      if (value) {
        cell.values.push({field:"safeUntil",type:"Instant",value});
        cell.unknown=cell.unknown.filter(k=>k!=="safeUntil");
      }
    }
    if (!pick || !pick.fields.every(k=>cell.unknown.includes(k))) continue;
    if (check([and([r.when,pick.bad])])[0]) continue;
    cell.selection=pick.claim;
    cell.unknown=cell.unknown.filter(k=>!pick.fields.includes(k));
  }
  // Keep the original exit proof if the example budget cannot also
  // accommodate the distinct result labels.
  if (cells.some(c=>c.equations)) {
    let available=prefixLimits.goals-cells.reduce((n,c)=>n+(c.calculation?.cases.length??
      Math.max(1,2*new Set(c.values.map(x=>x.value.flag).filter(Boolean)).size)),0);
    for (const c of cells) {
      const choices=suggestOutcomes(c,h.routes[c.index],plan.strings,check);
      if (choices && choices.values.length-1<=available) {
        c.outcomes=choices;
        available-=choices.values.length-1;
        try {
          const r=h.routes[c.index];
          const bands=resultBands(c,r,outcomeTerms(c,r,plan.strings),check);
          if (bands) c.bands=bands;
        } catch { /* Keep the original labels. */ }
      }
    }
  }
  const questions=new Map();
  for (const [i,c] of cells.entries()) if (c.equations) {
    try {
      const state=plan.states.find(x=>x.tag===c.to);
      const proposal=selectSplit(plan,h,h.routes[c.index],state,tests=>check(tests,true));
      if (proposal?.split) c.split=proposal.split;
      if (proposal?.question) questions.set(i,proposal.question);
    } catch { /* Keep the checked assignments if the stronger search is inconclusive. */ }
  }
  const final=refine?.(plan,h,cells) ?? cells;
  const claim={state:h.from,event:h.event,timer,...timer && alarmSources(plan.timers,p.machine.source.states,h),
    line:h.line,cells:final,...scope};
  return {claim,...questions.size && {questions},...proveCases(plan,original,final,omitted,local)};
}
