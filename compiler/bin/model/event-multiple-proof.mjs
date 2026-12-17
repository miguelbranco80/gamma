// One decision may skip any number of its send sites. Keep their source
// order and separate field namespaces, even when two operations coincide.
import {formulaReader} from "./decision-formula.mjs";
import {expressionTerm} from "./decision-rule.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {activeTags,layoutCheck,optionErrors,optionRead,readErrors,suggestOptions} from "./event-options.mjs";
import {suggestValues,valueTerm} from "./event-values.mjs";
import {eventWords} from "./event-words.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {once,query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const limits={sites:4,values:64,bytes:4<<20};
const no=x=>"(not "+x+")";
const exact=(mask,terms)=>and(terms.map((x,i)=>mask&(1<<i)?x:no(x)));
const sorted=keys=>[...keys].sort();

function inventory(plan,p,h) {
  const m=p.machine, states=m.source.states, from=states[h.from], [r]=h.routes;
  const timer=m.inputs.timers.has(h.event), caller=m.inputs.events.has(h.event);
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length &&
    same(plan.handlers.filter(k=>k.from===h.from && k.event===h.event),[h]) &&
    from?.on[h.event]===h.line && h.domain && h.valid && timer!==caller &&
    (timer ? from.timer===h.event : plan.callers.includes(h.event)) &&
    !m.local && !m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel,
    "Incomplete or unsupported caller or timer");
  const timers=new Map(plan.entryTimers.map(t=>[t.state,t]));
  requireThat(timers.size===plan.entryTimers.length && timers.size===plan.timers.length &&
    same(sorted(Object.keys(states).filter(s=>states[s].timer)),sorted(timers.keys())) &&
    plan.timers.every(t=>same(t,timers.get(t.state)) && states[t.state].timer===t.event &&
      Number.isSafeInteger(t.delayMs) && t.delayMs>=0),"Inconsistent entry timers");
  const state=plan.states.find(s=>s.tag===r.to), wire=p.layout.states[m.version];
  requireThat(h.routes.length===1 && r.when && r.sends.length>=2 && r.sends.length<=limits.sites &&
    !r.localReplies.length && (r.entered || r.to===h.from) && state?.terminal===m.terminalTags.has(r.to) &&
    (state.terminal || Object.hasOwn(states,r.to)) && Object.hasOwn(wire,h.from) && Object.hasOwn(wire,r.to),
    "Unsupported destination or number of requests");
  layoutCheck(p.layout,h,{saved:wire[h.from],input:p.layout.events[h.event],
    start:["record",p.layout.context],now:"Instant"},true);
  requireThat(Object.keys({...h.shape,...h.slots}).every(k=>h.vars[k]),"Missing event input");
  layoutCheck(p.layout,state,{saved:wire[r.to]},true,true);
  for (const s of r.sends) {
    const op=p.layout.operations[s.operation];
    requireThat(s.when && ["read","write"].includes(s.kind) && op?.mode===s.kind &&
      !Object.keys(s.slots).length && same(sorted(Object.keys(s.fields)),sorted(Object.keys(s.shape))),
      "Need a complete scalar request");
    layoutCheck(p.layout,s,{sent:op.payload},true);
  }
  const alarm=r.entered && timers.get(r.to);
  const exit={index:0,to:r.to,entered:r.entered,terminal:state.terminal,line:r.line,
    ...(alarm && {arm:{event:alarm.event,delayMs:alarm.delayMs}})};
  const header={state:h.from,event:h.event,line:h.line,timer,...(timer && {delayMs:timers.get(h.from).delayMs}),
    ...eventBoundary(p)};
  return {header,exit,state};
}

function fields(state,tags) {
  const entries=Object.entries(state.shape);
  for (const {field,tag} of tags) {
    const root=field+".#as_"+tag;
    entries.push(...Object.entries(state.slots).filter(([k])=>k===root || k.startsWith(root+".")));
  }
  return entries;
}
const sent=s=>[...Object.entries(s.shape),["timeout","Duration"],
  ...(s.safeUntil===undefined?[]:[["safeUntil","Instant"]])];
const binding=(s,field)=>field.startsWith("sent.") ? s.fields[field] : s[field];

function propose(plan,h,state,exit) {
  const [r]=h.routes, read=suggestValues(plan,h), reader=formulaReader(plan,h);
  const values=(entries,get)=>entries.map(([field,type])=>{
    const term=get(field), value=read(term,type)??optionRead(h,term,type);
    requireThat(value,"No exact value for "+field);
    return {field,type,value};
  });
  const unknown=[], options=suggestOptions(state,h,r,unknown), tags=activeTags(state,r);
  requireThat(!unknown.length,"Incomplete saved options");
  const requests=r.sends.map(s=>({
    operation:s.operation,kind:s.kind,line:s.line,
    ...(s.when!=="true" && {when:reader.path(s.when).filter(x=>x!==true)}),
    values:values(sent(s),k=>binding(s,k))}));
  return {...exit,values:values(fields(state,tags),k=>r.updates[k]),options,tags,requests,unknown};
}

// A mask may describe a perfectly typed state that a fresh run cannot
// produce. For conditions on saved presence flags only, try the invariant
// "this exact combination never occurs". Check init, every incoming exit
// and every stay, assuming it only for steps that start in this state.
// Upgrades and preloaded instances are outside this separate induction.
function exclusion(plan,h,c,mask,active) {
  const keys=c.requests.map(q=>q.when?.[0]?.[1]);
  if (!keys.every((k,i)=>typeof k==="string" && k.startsWith("saved.") && k.endsWith(".#isSome") &&
      same(c.requests[i].when,[["field",k,"boolean"]]))) return;
  const incoming=plan.handlers.flatMap(k=>k.routes.filter(r=>r.to===h.from).map(r=>({k,r})));
  if (!incoming.length || !plan.handlers.some(k=>k.from===null)) return;
  const pattern=vars=>exact(mask,keys.map(k=>vars[k]));
  const errors=[and([h.domain,h.valid,active,no(pattern(h.vars))])];
  for (const {k,r} of incoming) {
    const loop=k.from===h.from;
    if (!k.domain || !k.valid || !r.when || keys.some(key=>!r.updates[key] ||
        loop && (!k.vars[key] || k.slots[key]!=="Bool"))) return;
    errors.push(and([k.domain,k.valid,r.when,loop?no(pattern(k.vars)):"true",pattern(r.updates)]));
  }
  return or(errors);
}

// Re-encode the published equations independently of proposal generation.
// Read a Some payload only when its own site is active. The state update
// always applies, including the case where all request sites are skipped.
export function multipleProof(plan,p,source,proposed) {
  const {header,exit,state}=inventory(plan,p,source);
  const h=eventWords(plan,source), [r]=h.routes, c=proposed??propose(plan,h,state,exit);
  const {values,options,tags,requests,unknown,...metadata}=c;
  requireThat(same(metadata,exit) && requests.length===r.sends.length && Array.isArray(options) &&
    Array.isArray(tags) && same(unknown,[]),
    "Changed exit or incomplete requests");
  const bad=[no(r.when),...optionErrors(state,h,r,c,{separatePayloads:true})];
  let left=limits.values;
  function differences(entries,assignments,get) {
    requireThat(entries.length===assignments.length && (left-=entries.length)>=0,"Incomplete or oversized equations");
    return entries.flatMap(([field,type],i)=>{
      const actual=get(field), v=assignments[i], x=v.value;
      requireThat(actual && v.field===field && v.type===type,"Missing or mistyped equation for "+field);
      if (x.key?.includes(".#Some")) return readErrors(h,x,type,actual);
      const expected=x.word ? {word:x.word} : x.key ?
        {key:x.key,...(x.delta!==undefined && {delta:x.delta})} : {literal:x.literal};
      requireThat(same(x,expected),"Unsupported equation");
      return [wrong(actual,valueTerm(x,type,h,plan.strings))];
    });
  }
  bad.push(...differences(fields(state,tags),values,k=>r.updates[k]));
  for (const [i,s] of r.sends.entries()) {
    const {operation,kind,line,when,values}=requests[i];
    requireThat(operation===s.operation && kind===s.kind && line===s.line && !!when===(s.when!=="true"),
      "Changed request order or identity");
    const enabled=when ? expressionTerm(h,["and",...when],plan.strings,bad)[1] : "true";
    bad.push(wrong(s.when,enabled),and([s.when,or(differences(sent(s),values,k=>binding(s,k)))]));
  }
  const base=and([h.domain,h.valid]), terms=r.sends.map(s=>s.when);
  const regions=Array.from({length:2**terms.length},(_,mask)=>{
    const active=exact(mask,terms);
    return {mask,active,induction:exclusion(plan,h,c,mask,active)};
  });
  bad.push(no(once(regions.map(x=>x.active))));
  const script=plan.smt+"; "+h.from+" on "+h.event+" L"+h.line+"\n; "+JSON.stringify(c)+"\n"+
    "; Nonempty source domain?\n"+query(base)+regions.map(({mask,active,induction})=>
      "; Mask "+mask+" in the typed projection?\n"+query(and([base,active]))+
      (induction?"; Can an incoming step break its exclusion from fresh runs?\n"+query(induction):"")).join("")+
    "; Wrong exit, presence, saved field, ordered request or timing?\n"+query(and([base,or(bad)]));
  const expected=solve(script,limits).split("\n");
  requireThat(expected[0]==="sat" && expected.at(-1)==="unsat" &&
    expected.every(x=>x==="sat" || x==="unsat") &&
    expected.length===2+regions.reduce((n,r)=>n+1+Number(!!r.induction),0),
    "Incomplete or conflicting multiple-request rule");
  const targets=[], activations=[], freshExcluded=[];
  let i=1;
  for (const {mask,active,induction} of regions) {
    const typed=expected[i++]==="sat", excluded=induction && expected[i++]==="unsat";
    const sites=requests.flatMap((_,j)=>mask&(1<<j)?[j]:[]);
    activations.push({mask,sites,typed});
    if (typed && excluded) freshExcluded.push(mask);
    if (typed && !excluded) targets.push({h,goal:active,target:mask});
  }
  const claim={...header,cells:[c],activations,freshExcluded};
  return {claim,script,expected,targets};
}
