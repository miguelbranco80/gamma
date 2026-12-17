// Find an input sequence on which an unproved field might actually
// differ. Connect each write site to its own last offer. Only an
// independent SQLite handoff can turn a proposal into an observation.
import {ContractError} from "../../../runtime/src/index.ts";
import {decideEarly} from "./early-input-run.mjs";
import {and} from "./induction-logic.mjs";
import {limits} from "./offered-record-proof.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,rename} from "./source-prefix.mjs";
import {leaves,project} from "./whole-record.mjs";

const bounds={...prefixLimits,...limits.search};

function* actualInputs(p,steps,stats,gaps) {
  function* next(i,frame,inputs) {
    const step=steps[i];
    if (step.from!==(frame?.state.tag??null)) return;
    for (const input of inputsFor(p,step,frame,gaps)) {
      if (stats.decisions>=limits.decisions/2) return;
      if (p.machine.inputs.events.has(step.event)) input.event.eventId="offer-"+i;
      if (!valid(p,input) || input.event?.timerId && i+1!==steps.length) continue;
      let decision;
      stats.decisions++;
      try { decision=decideEarly(p,frame,input); }
      catch (err) { if (fault(err) || err instanceof ContractError) continue; throw err; }
      if (!decision || decision.states[0]?.tag!==step.to) continue;
      const path=[...inputs,input];
      if (i+1===steps.length) yield path;
      else if (decision.queued.flat().every(c=>c.readonly)) yield* next(i+1,decision.frame,path);
    }
  }
  yield* next(0,undefined,[]);
}

export function* proposedChanges(plan,p,c,stats) {
  const open=c.fields.filter(k=>!c.kept.includes(k));
  if (!open.length || !plan) return;
  const schema=leaves(p.layout,c.record), shape=plan.states.find(s=>s.tag===c.to).shape;
  const jobs=[];
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    if (s.operation!==c.operation) continue;
    const sent=project(schema,s.fields,s.shape,c.sent);
    for (const k of open) jobs.push({h,r,s,k,term:sent.get(k).term});
  }
  function restrict(path) {
    const n=path.length-1,{h,s,k,term}=path[n];
    const i=path.findLastIndex(t=>t.h.from===c.state && t.h.event===c.event);
    if (i<0 || path[i].r.to!==c.to) return "false";
    const offered=project(schema,path[i].r.updates,shape,c.at);
    const at=rename(h.vars.now,n), until=s.safeUntil && rename(s.safeUntil,n);
    return and([rename(s.when,n),until?"(< "+at+" "+until+")":"true",
      "(distinct "+rename(offered.get(k).term,i)+" "+rename(term,n)+")"]);
  }
  const gaps=new Set(), explored={assignments:0};
  try {
    for (const {steps} of proposals(plan,jobs,{explored},gaps,bounds,restrict)) {
      if (stats.decisions>=limits.decisions/2) break;
      yield* actualInputs(p,steps,stats,gaps);
    }
  } finally {
    (stats.searches??=[]).push({...explored,gaps:[...gaps]});
  }
}
