// Ordinary samples can miss the last legal sequence number. Look for a
// closed wait with a single fixed value, then try to get there from init.
// These queries propose histories only. callerClosure must prove the real
// saved checkpoint again, and the normal caller replay must reach it.
import {decision} from "./guided-replay.mjs";
import {and,numeric,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {dependencies} from "./numeric-thresholds.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const boundaryLimits=Object.freeze({fields:4,constants:8,steps:8,paths:24,goals:8,perGoal:8,assignments:12});
const bounds={...prefixLimits,...boundaryLimits};
const term=x=>x<0?"(- "+(-x)+")":String(x);

function targets(plan,model) {
  const {handlers,snapshot,timer,ask,questions}=model;
  const used=dependencies(plan.smt), fields=new Map();
  for (const h of handlers) {
    const guards=h.routes.flatMap(r=>[
      ...(r.to!==snapshot.tag || timer && r.entered || r.sends.length?[r.when]:[]),
      ...r.sends.map(s=>s.when),
    ]);
    for (const [k,t] of used(h,guards)) if ((k==="saved" || k.startsWith("saved.")) && numeric(t) && !fields.has(k))
      fields.set(k,h);
  }
  if (!fields.size) return [];
  // Sweep the machine's constants as well as the host number limits.
  // A caller value can have a narrower range than its saved copy.
  const values=[...new Set([0,1,-1,Number.MAX_SAFE_INTEGER,Number.MIN_SAFE_INTEGER,
    ...plan.constants.slice(0,bounds.constants).flatMap(x=>[x,-x,x-1,x+1,-x-1,1-x]).filter(Number.isSafeInteger)])];
  const candidates=[];
  for (const [key,h] of [...fields].slice(0,bounds.fields)) for (const value of values) {
    const fact={key,value,equal:true,term:term(value)};
    const {active,violations}=questions([fact]);
    candidates.push({h,fact,live:or(active),bad:or(violations)});
  }
  const {answers}=ask(candidates.flatMap(x=>[x.live,x.bad]));
  const jobs=[];
  for (const [i,{h,fact}] of candidates.entries()) {
    if (answers[2*i]!=="sat" || answers[2*i+1]!=="unsat") continue;
    const goal=and(["(= "+h.vars[fact.key]+" "+fact.term+")",or(h.routes.map(r=>r.when))]);
    // A fresh copy from another state is often reached sooner without
    // repeating stays that preserve the field we need. Keep all edges.
    const predecessors=(_,items)=>items.toSorted((a,b)=>Number(b.r.entered)-Number(a.r.entered));
    jobs.push({h,goal,target:fact,predecessors});
  }
  return jobs;
}

function history(p,steps,target) {
  const path=[];
  let frame,before;
  for (const step of steps) {
    if ((frame?.state.tag??null)!==step.from) return;
    before=frame;
    for (const input of inputsFor(p,step,before,new Set())) {
      if (!valid(p,input)) continue;
      const next=decision(p,before,input).frame;
      if (!next || step.to && next.state.tag!==step.to) continue;
      path.push(input);
      frame=next;
      break;
    }
    if (frame===before) return;
  }
  if (!before || observed({saved:before.state.value},target.key)!==target.value) return;
  return {before,paths:[path]};
}

export function* idleBoundaries(plan,p,model,skips) {
  if (performance.now()>=model.until) return;
  const jobs=targets(plan,model);
  if (!jobs.length) return;
  const local=new Set();
  const seen=new Set();
  for (const {steps,target} of proposals(plan,jobs,{explored:{assignments:0}},local,bounds)) {
    if (performance.now()>=model.until) break;
    try {
      const trial=history(p,steps,target);
      if (!trial || trial.before.state.tag!==model.snapshot.tag) continue;
      const id=JSON.stringify(trial.paths[0]);
      if (!seen.has(id)) yield trial;
      seen.add(id);
    } catch (e) { local.add(e.message.slice(0,100)); }
  }
  if (!seen.size) for (const gap of local) skips.add("Caller limit search · "+gap);
}
