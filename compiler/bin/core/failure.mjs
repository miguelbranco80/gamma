// Diagnose an actual rollback against the projected checks. The set of
// alternatives comes from the whole handler. No requested question,
// post-state, inferred invariant or successful sibling is a premise.
import { and } from "../model/induction-logic.mjs";
import { bindings } from "./bindings.mjs";
import { eq,fields,not } from "./graph.mjs";
import { queries } from "./proof.mjs";
import { declarations } from "./text.mjs";

function pin(plan,h,{start,init,now,state,event}) {
  const seen = bindings(h,{start,init,now,saved:state?.value,input:event?.payload});
  const types = fields(h), words = [...plan.strings], terms = [];
  for (const [key,value] of Object.entries(seen)) {
    const type = types[key];
    let literal;
    if (type === "String" && typeof value === "string") {
      // Only equality matters. Share the compiler's literal numbering.
      if (!words.includes(value)) words.push(value);
      literal = words.indexOf(value);
    } else if (type === "Bool" && typeof value === "boolean") literal = String(value);
    else if (type && type !== "Bool" && type !== "String" && Number.isSafeInteger(value))
      literal = value < 0 ? "(- "+(-value)+")" : String(value);
    else continue;
    terms.push(eq(h.vars[key],literal));
  }
  return and(terms);
}

export function locate(graph,attempt,name="failure",out) {
  const phase = attempt?.phase;
  if (phase !== "decision" && phase !== "commit")
    return {phase,candidates:[],reason:"Outside a recorded decision"};
  const from = attempt.state?.tag ?? null, event = attempt.event?.kind ?? null;
  const nodes = graph.nodes.filter(({h})=>h.from === from && h.event === event);
  if (nodes.length !== 1) return {phase,candidates:[],reason:"No unique source handler"};
  const [node] = nodes;
  // Expression evaluation finishes before a proposal returns. Timer
  // arithmetic runs only while persisting it. A checked value can have
  // both a construction step and a protocol validator.
  const other = phase === "decision" ? "timer" : "expression";
  const sites = graph.sites.filter(p=>p.node === node && p.site.kind !== other);
  if (!sites.length) return {phase,candidates:[],reason:"No matching check"};
  const {plan} = graph;
  const header = declarations + plan.smt + graph.words.definitions +
    "(assert "+pin(plan,node.h,attempt)+")\n";
  const jobs = [{id:"input",term:"true"}];
  for (const {id,site} of sites) {
    // Inactive arms cannot explain a failure. An opaque check still
    // competes if its arm could execute, but can never convict alone.
    const bad = and([site.when,site.safe === null ? "true" : not(site.safe)]);
    jobs.push({id:id+"/possible",term:bad},{id:id+"/alternative",term:not(bad)});
  }
  const {answers,proof} = queries(header,jobs,name,out);
  const candidates = sites.filter((_,i)=>answers[1+2*i] !== "unsat").map(p=>p.id);
  const i = sites.findIndex(p=>p.id === candidates[0]);
  const forced = answers[0] === "sat" && candidates.length === 1 && sites[i].site.safe !== null &&
    answers[1+2*i] === "sat" && answers[2+2*i] === "unsat";
  const reason = answers[0] !== "sat" ? "Input could not be confirmed" :
    !candidates.length ? "No projected fault on this input" :
    candidates.length > 1 ? "Multiple possible faults" : "Fault is not forced by the recorded input";
  return {phase,candidates,...(forced ? {site:candidates[0]} : {reason}),proof};
}
