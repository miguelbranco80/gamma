// Independently verify a characterization of an entire handler. The
// alternative is a fresh arbitrary mathematical integer. It need not
// resemble a result chosen by the implementation.
import {checkEffects} from "./decision-coverage.mjs";
import {and,numeric,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

export const limits={bytes:6<<20,lower:12,proposals:16,results:4};
const candidate="alternativeQuantity";
const key=k=>typeof k==="string" && /^(input|start|saved)(\.\w+)*$/.test(k);

function numericTerm(h,k) {
  requireThat(key(k) && numeric(h.shape[k]) && h.vars[k],"Expected a numeric field");
  return h.vars[k];
}

function eligible(h,{upper,factor,filters,lower,extra,gates},q) {
  requireThat(Number.isSafeInteger(factor) && factor>0 && upper.length>=2,"Missing quantity limits");
  const clauses=["(<= 1 "+q+" "+Number.MAX_SAFE_INTEGER+")"];
  for (const [a,b] of filters) {
    requireThat([a,b].every(k=>key(k) && h.vars[k] && h.shape[k]==="String"),"Expected a text comparison");
    clauses.push("(= "+h.vars[a]+" "+h.vars[b]+")");
  }
  for (const {key,above} of gates??[]) {
    requireThat(Number.isSafeInteger(above) && above>0,"Invalid quantity threshold");
    clauses.push("(> "+numericTerm(h,key)+" "+above+")");
  }
  for (const {key,minus,offset} of upper) {
    let cap=numericTerm(h,key);
    if (minus!==undefined) cap="(- "+cap+" "+numericTerm(h,minus)+")";
    if (offset!==undefined) {
      requireThat(Number.isSafeInteger(offset) && offset>0,"Invalid quantity offset");
      cap="(- "+cap+" "+offset+")";
    }
    if (extra!==undefined) {
      requireThat(Number.isSafeInteger(extra) && extra>0 && extra<factor,"Invalid rounding adjustment");
      cap="(+ "+cap+" "+extra+")";
    }
    clauses.push("(<= "+q+" "+cap+")");
  }
  if (factor>1) clauses.push("(= 0 (mod "+q+" "+factor+"))");
  if (lower) clauses.push("("+(lower.strict?">":">=")+" "+q+" "+numericTerm(h,lower.key)+")");
  return and(clauses);
}

function model(plan,claim) {
  checkEffects(plan);
  const {state,event,line,to,field}=claim;
  const handlers=plan.handlers.filter(h=>h.from===state && h.event===event);
  requireThat(!plan.gaps.length && handlers.length===1 && handlers[0].line===line,"Incomplete quantity handler");
  const [h]=handlers, target=plan.states.find(s=>s.tag===to);
  requireThat(state!==to && target && !target.terminal && key(field) && numeric(target.shape[field]) &&
    h.routes.length && h.routes.every(r=>r.to!==to || r.entered && r.updates[field]),"Missing target assignment");
  const domain=and([h.domain,h.valid]), takes=or(h.routes.filter(r=>r.to===to).map(r=>r.when));
  const misses=or(h.routes.filter(r=>r.to!==to).map(r=>r.when));
  const header="; Largest admitted quantity for "+plan.digest+"\n"+plan.smt+
    "(declare-const "+candidate+" Int)\n(assert "+domain+")\n";
  return {h,header,takes,misses};
}

function violations({h},claim) {
  const possible=eligible(h,claim,candidate);
  // Every route counts, including any other entry to the same state.
  return h.routes.map(r=>{
    if (r.to!==claim.to) return and([r.when,possible]);
    const y=r.updates[claim.field];
    return and([r.when,or(["(not "+eligible(h,claim,y)+")",and([possible,"(> "+candidate+" "+y+")"])])]);
  });
}

export function quantityCertificate(plan,claim) {
  const context=model(plan,claim), {header,takes,misses}=context;
  // Check that an entry and a refusal are both possible in the
  // abstraction, and that the exits neither overlap nor leave a gap.
  const script=header+"; "+JSON.stringify(claim)+"\n"+
    "; Entry and alternative route are both possible. Expect sat twice.\n"+query(takes)+query(misses)+
    "; Can an input take both or neither? Expect unsat.\n"+query("(= "+takes+" "+misses+")")+
    "; Can a route decline a feasible amount, pick an ineligible one or leave room for more? Expect unsat.\n"+
    query(or(violations(context,claim)));
  return {script,proof:{digest:hash(script),expected:["sat","sat","unsat","unsat"]}};
}

export function findQuantity(plan,proposal) {
  const context=model(plan,proposal), {h,header}=context;
  const refs=Object.keys(h.shape).filter(k=>key(k) && numeric(h.shape[k])).slice(0,limits.lower);
  const trials=[];
  for (const filters of proposal.filters.length?[[],proposal.filters]:[[]]) {
    for (const lower of [null,...refs.flatMap(key=>[{key},{key,strict:true}])])
      trials.push({...proposal,filters,...lower && {lower}});
  }
  const script=header+trials.map(c=>query(or(violations(context,c)))).join("");
  const answers=solve(script,limits).split("\n");
  requireThat(answers.length===trials.length && answers.every(s=>["sat","unsat"].includes(s)),"Unknown quantity proposal");
  const claim=trials[answers.indexOf("unsat")];
  if (!claim) return;
  const certificate=quantityCertificate(plan,claim);
  requireThat(same(solve(certificate.script,limits).split("\n"),certificate.proof.expected),
    "Unconfirmed quantity characterization");
  return {claim,...certificate};
}
