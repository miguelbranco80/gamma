// A statement about one decision that belongs to a committed transaction.
// Neither entering the next state nor queuing a command promises that
// it will still be present after all replays in the same transaction.
import {observed} from "./invariant-samples.mjs";
import {and} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";

export function eventBoundary({machine:m,layout,checks,info},assigned=false) {
  const deferred=[...new Set(Object.values(m.source.states).flatMap(s=>s.defer))].sort();
  const rules=layout.rules??[];
  const emits=Object.values(layout.operations).some(s=>s.mode==="emit");
  requireThat(deferred.every(k=>m.inputs.events.has(k)!==m.inputs.timers.has(k)),
    "Only deferred caller inputs and alarms");
  requireThat(!!m.protocol.guarded===!!rules.length && (!rules.length ||
    info.ignoredEnforcements===0 && typeof checks?.incoming==="function" &&
    typeof m.protocol.decision==="function" && typeof m.protocol.exchange==="function" &&
    rules.every(r=>(!r.from || assigned && m.local?.role==="writer" && r.from===m.local.operation) &&
      (layout.operations[r.operation] || assigned && m.local?.role==="writer" && r.reply && r.operation===m.local.operation)) &&
    same(checks?.rows.map(r=>[r.name,r.operation,r.line,r.reply]),
      rules.map(r=>[r.name,r.operation,r.line,r.reply]))),"Missing executable guard coverage");
  if (deferred.length || rules.length || emits)
    return {boundary:{deferred,guarded:!!rules.length,emits}};
  return {};
}

// A handler can receive an earlier firing even when its own state
// arms a timer of the same name. Only the latter has a local delay.
export function alarmSources(timers,states,h) {
  const declarations=timers.filter(t=>t.event===h.event);
  const local=declarations.find(t=>t.state===h.from);
  const deferredFrom=declarations.filter(t=>states[t.state].defer.includes(t.event))
    .map(({state,delayMs})=>({state,delayMs}));
  requireThat(local || deferredFrom.length,"No source defers this alarm");
  return {...(local ? {delayMs:local.delayMs} : {outside:true}),
    ...deferredFrom.length && {deferredFrom}};
}

// A due alarm may be dispatched much later. Move only its dispatch
// clock, keeping the actual due timer and its original payload intact.
export function* alarmSamples(inputs,h,vars,limit) {
  for (const input of inputs) {
    yield input;
    if (!vars) continue;
    const tried=new Set();
    for (const [key,type] of Object.entries(h.shape)) {
      if (type!=="Instant" || !/^(start|saved)(\.|$)/.test(key)) continue;
      const atMs=observed(vars,key);
      if (Number.isSafeInteger(atMs) && input.atMs<atMs && atMs<=limit && !tried.has(atMs)) {
        yield {...input,atMs};
        tried.add(atMs);
      }
    }
  }
}

// A caller can arrive while a due timer still awaits a worker. When a
// saved clock coincides with the live alarm, prefer its exact boundary
// and adjacent milliseconds. Keep the solver's input as a fallback.
export function* callerSamples(inputs,h,frame,limit) {
  const vars={start:frame.context,saved:frame.state.value};
  const dates=new Set(Object.entries(h.shape).flatMap(([k,t])=>
    t==="Instant" && /^(start|saved)(\.|$)/.test(k) ? [observed(vars,k)] : []));
  const alarm=frame.timers.find(t=>dates.has(t.due));
  if (!alarm) { yield* inputs; return; }
  const {due}=alarm;
  for (const input of inputs) {
    for (const atMs of new Set([due,due-1,due+1,input.atMs])) {
      if (atMs===input.atMs) yield input;
      else if (Number.isSafeInteger(atMs) && frame.now<=atMs && atMs<=limit) yield {...input,atMs};
    }
  }
}

// A model that happens to give every String the same value can hide
// crossed fields. Try distinct arguments and a single failing comparison
// in a negated conjunction. This is an optional witness preference only.
export function callerPreference(plan,h,claim) {
  const negative=claim.cells.flatMap(c=>c.condition?.rule??[]).find(x=>x[0]==="not" && x[1]?.[0]==="and");
  const terms=negative?.[1].slice(1);
  const field=x=>x?.[0]==="field" && x[2]==="string" && h.vars[x[1]];
  if (!terms || terms.length<2 || !terms.every(x=>["=","distinct"].includes(x[0]) && field(x[1]) && field(x[2]))) return;
  const texts=Object.keys(h.shape).filter(k=>h.shape[k]==="String" && /^(start|input)\./.test(k));
  const inputs=texts.filter(k=>k.startsWith("input."));
  if (inputs.length<2 || texts.length>16) return;
  const fresh=plan.strings.length;
  const hints=texts.map((k,i)=>k.startsWith("start.") ?
    "(= "+h.vars[k]+" "+(fresh+i)+")" : "(>= "+h.vars[k]+" "+fresh+")");
  hints.push("(distinct "+inputs.map(k=>h.vars[k]).join(" ")+")");
  const misses=terms.map(([op,a,b])=>"(ite ("+op+" "+field(a)+" "+field(b)+") 0 1)");
  const equal=terms.map(([,a,b])=>"(= "+field(a)+" "+field(b)+")");
  return cell=>{
    if (cell.condition?.rule?.includes(negative)) return and([...hints,"(= 1 (+ "+misses.join(" ")+"))"]);
    // When the outer test alone decides, try a fully matching input.
    return and(cell.condition?.rule?.length===1?[...hints,...equal]:hints);
  };
}
