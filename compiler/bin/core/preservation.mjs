// The only induction rule. Search supplies predicates. Neither a search
// result nor a replay can discharge one of these proof obligations.
import { and, or, invariant } from "../model/induction-logic.mjs";
import { obligations } from "../model/prerequisites.mjs";
import { count, handled } from "../model/relations.mjs";
import { requireThat } from "../model/load.mjs";
import { not } from "./graph.mjs";

// Use the same premise and postcondition for a local back edge and
// for a committed reaction. Extra requirements are goals, never guards.
export function inductiveStep(before,guard,after,extra=[]) {
  return {at:and([before,guard]),good:extra.length ? and([after,...extra]) : after};
}

export function preservation(model) {
  const { states, steps } = model;
  const checks = steps.map((step,index) => {
    const { h, r, guard, pre, post } = step;
    requireThat(states.has(r.to) && (h.from === null || states.has(h.from)), "Unrepresented induction state");
    const before = invariant(states.get(h.from),pre);
    const after = invariant(states.get(r.to),post);
    const extra = obligations(model.rules ?? [],h,r,pre);
    const {at,good} = inductiveStep(before,guard,after,extra);
    return { id:(h.from === null ? "entry/" : "preserve/") + (step.id ?? index),
      // Keep the postcondition on its own line in the proof archive.
      step, term:and([at,"\n  "+not(good)]) };
  });
  // Any strengthening of admission is itself a proof obligation.
  for (const [i,check] of (model.replyChecks ?? []).entries())
    checks.push({ ...check, id:"reply/"+i });
  for (const [i,h] of (model.admissions ?? []).entries())
    checks.push({ id:"input/"+i, label:"Can a valid "+h.event+" violate its numeric premise at L"+h.line+"?",
      term:and([h.domain,h.valid,not(h.inputNumbers)]) });
  return checks;
}

function explain({step,label,term}) {
  if (!step) return "; "+label+"\n"+term;
  const { h, r, post } = step;
  const name = h.from === null ? "init" : h.from + " on " + h.event;
  const fields = Object.entries(h.vars).map(([k,v])=>v+"="+k).join(" ");
  const results = Object.entries(post).filter(([k])=>k.startsWith("saved.#returns."))
    .map(([k,v])=>"\n; result "+r.to+"."+k.slice("saved.#returns.".length)+" = "+v).join("");
  return "; "+name+" -> "+r.to+" at L"+r.line+"\n; "+fields+results+"\n"+term;
}

// The compact archive also requires a satisfiable abstract start.
// Other clients ask about launch and commitment independently.
export function grouped(model, checks) {
  const starts = model.steps.filter(s => s.h.from === null).map(s => s.guard);
  const counters = model.operations.map(({operation,used},i)=>"; n"+i+" = "+count(operation)+
    (used ? ", h"+i+" = "+handled(operation) : "")).join("\n");
  return { header:model.header+counters+"\n", jobs:[
    { id:"launch", note:"Is there an abstract initial decision? Expect sat.", term:or(starts) },
    { id:"preservation", note:"Can init or any step break the final conjunction? Expect unsat.",
      term:"(or\n"+checks.map(explain).join("\n")+"\n)" }
  ] };
}
