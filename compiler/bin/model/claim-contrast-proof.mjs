// Opening is the last arrival from another state, including init.
// A same-state re-entry can reset an alarm while retaining a saved
// instant. Prove the saved value itself on every incoming transition.
import {checkEffects} from "./decision-coverage.mjs";
import {and,or} from "./induction-logic.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

export const limits={...bounds,dates:4,elapsedMs:30*86400000};
const query=term=>"(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const integer=n=>n<0?"(- "+(-n)+")":String(n);
const plus=(term,n)=>"(+ "+term+" "+integer(n)+")";
const different=(a,b)=>a && b ? "(distinct "+a+" "+b+")" : "true";
const expected=["sat","unsat","sat","unsat","unsat"];
const date=k=>/^saved(\.\w+)*$/.test(k);

export function claimQuestions(plan,rule) {
  const {state,event,line}=rule;
  if (!plan.callers.includes(event)) return [];
  const h=plan.handlers.find(h=>h.from===state && h.event===event && h.line===line);
  if (!h) return [];
  const keys=Object.keys(h.shape).filter(k=>date(k) && h.shape[k]==="Instant");
  if (!keys.length || keys.length>limits.dates) return [];
  const operations=new Set(h.routes.flatMap(r=>r.sends.filter(s=>s.kind==="write" && s.safeUntil).map(s=>s.operation)));
  return [...operations].map(operation=>({state,event,line,operation,keys,
    examples:rule.examples.filter(e=>e.request?.kind===operation && Number.isSafeInteger(e.request.safeUntilMs))}));
}

function label(digest,proof,{state,event,line,operation,key,offsets,from,shiftMs}) {
  return hash(JSON.stringify([digest,proof,state,event,line,operation,key,offsets,from,shiftMs]));
}

export function provedClaim(digest,row) {
  const {proof}=row;
  return proof?.digest && same(proof.expected,expected) && proof.label===label(digest,proof.digest,row);
}

export function proveClaim(plan,claim) {
  checkEffects(plan);
  const {state,event,line,operation,key,offsets,from,shiftMs}=claim;
  const keys=Object.keys(offsets);
  requireThat(!plan.gaps.length && ["saved","queue"].includes(from) && Number.isSafeInteger(shiftMs) &&
    keys.includes(key) && keys.length<=limits.dates && keys.every(k=>date(k) && Number.isSafeInteger(offsets[k])) &&
    plan.handlers.filter(h=>h.from===state && h.event===event).length===1,"Incomplete dispatch date projection");
  const starts=[],changes=[],last=[],late=[],wrong=[];
  for (const h of plan.handlers) for (const r of h.routes) {
    const target=h.from===state && h.event===event;
    if (!target && r.to!==state) continue;
    const clock=h.vars.now;
    requireThat(h.domain && h.valid && r.when && clock,"Incomplete dispatch date inputs");
    const guard=and([h.domain,h.valid,r.when]);
    if (r.to===state) {
      const opening=h.from!==state;
      requireThat(!opening || r.entered,"Missing entry on state change");
      if (opening) starts.push(guard);
      const bad=keys.map(k=>different(r.updates[k],opening?plus(clock,offsets[k]):h.vars[k]));
      changes.push(and([guard,or(bad)]));
    }
    if (!target) continue;
    requireThat(h.line===line && keys.every(k=>h.shape[k]==="Instant" && h.vars[k]),"Different caller dates");
    // A successful queue may come from a FIFO replay. Use the clock
    // of this decision. No assumption about when a timer will fire.
    const saved=h.vars[key], age="(- "+clock+" opened)";
    const fixed=keys.map(k=>"(= "+h.vars[k]+" "+plus("opened",offsets[k])+")");
    const drift=from==="saved" ? integer(shiftMs) : plus(age,shiftMs);
    for (const s of r.sends.filter(s=>s.operation===operation)) {
      requireThat(s.kind==="write" && s.when && s.safeUntil,"Missing write cutoff");
      const issue=and([guard,s.when,...fixed,"(<= opened "+clock+")"]);
      last.push(and([issue,"(= "+clock+" (- "+saved+" 1))"]));
      // An unconditional send can still use the exact stored cutoff.
      // An already expired queue is not an opportunity for handoff.
      late.push(and([issue,"(> "+clock+" "+saved+")","(< "+clock+" "+s.safeUntil+")"]));
      wrong.push(and([issue,different("(- "+s.safeUntil+" "+saved+")",drift)]));
    }
  }
  const script="; Saved dates and dispatch for "+plan.digest+"\n; "+JSON.stringify(claim)+"\n"+
    plan.smt+"(declare-const opened Int)\n; Possible opening? Incorrect opening or later change?\n"+
    query(or(starts))+query(or(changes))+
    "; Under the proved offsets and ordered clocks, can the write queue one millisecond before the saved date?\n"+
    query(or(last))+"; Can a later queue precede its cutoff? Can the cutoff differ from the proposed equation?\n"+
    query(or(late))+query(or(wrong));
  const answers=solve(script,limits).split("\n");
  if (!same(answers,expected)) return;
  const digest=hash(script);
  return {script,proof:{digest,expected:answers,label:label(plan.digest,digest,claim)}};
}
