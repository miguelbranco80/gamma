// Existing state facts suggest pairs. Rebuild a smaller, independent
// induction over the current source. Neither samples nor archived facts
// are assumptions. A transfer between states must preserve the interval.
import {and,holds,numeric,or} from "./induction-logic.mjs";
import {relationCertificate} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

export const bounds={pairs:8,steps:12,examples:32,decisions:512,stores:16,bytes:8<<20};
export const width=({lower,upper})=>Number(lower.op===">")+Number(upper.op==="<");

export function intervals(facts) {
  const pairs=new Map();
  for (const {tag,excluded,facts:terms} of facts.states) {
    if (excluded) continue;
    const edges=terms.filter(f=>!f.shift && !f.plus && typeof f.b==="string" && f.b.startsWith("start.") &&
      (f.a==="saved" || f.a.startsWith("saved.")));
    for (const lo of edges) if ([">",">="].includes(lo.op)) {
      for (const hi of edges) if (lo.a===hi.a && lo.b!==hi.b && ["<","<="].includes(hi.op)) {
        const lower={key:lo.b,op:lo.op}, upper={key:hi.b,op:hi.op};
        const id=JSON.stringify([lower,upper]);
        // Keep one extra pair to mark truncation, and still collect
        // every supporting state for the pairs that will be checked.
        if (!pairs.has(id) && pairs.size>bounds.pairs) continue;
        if (!pairs.has(id)) pairs.set(id,{lower,upper,states:[]});
        pairs.get(id).states.push({tag,field:lo.a});
      }
    }
  }
  return [...pairs.values()];
}

export function proveInterval(plan,pair) {
  const {lower,upper}=pair;
  requireThat([lower,upper].every(x=>numeric(plan.context[x.key])),"Missing numeric start fields");
  const separation={a:upper.key,op:">=",b:lower.key,shift:width(pair)};
  const states=new Map(plan.states.map(s=>[s.tag,{facts:[],terminal:s.terminal}]));
  for (const {tag,field} of pair.states) {
    const shape=plan.states.find(s=>s.tag===tag)?.shape;
    requireThat(numeric(shape?.[field]),"Missing numeric state field");
    // Prove the required separation as a state invariant in its own
    // right, including the one-integer gap between two open endpoints.
    states.get(tag).facts.push({a:field,op:lower.op,b:lower.key},{a:field,op:upper.op,b:upper.key},separation);
  }
  const steps=plan.handlers.flatMap(h=>h.routes.map(r=>{
    requireThat(states.has(r.to) && (h.from===null || states.has(h.from)) &&
      h.vars[lower.key] && h.vars[upper.key],"Incomplete interval transition");
    const post={...r.updates,[lower.key]:h.vars[lower.key],[upper.key]:h.vars[upper.key]};
    return {h,r,pre:h.vars,post,guard:and([h.domain,r.when])};
  }));
  // Deliberately overapproximate a committed nonterminal start. A
  // satisfying assignment is only a possibility until a real create.
  const empty=steps.filter(s=>s.h.from===null && !states.get(s.r.to).terminal)
    .map(s=>and([s.guard,"(not "+holds(s.pre,separation)+")"]));
  const header="; Required intervals for "+plan.digest+"\n; "+JSON.stringify(pair)+"\n"+plan.smt+
    "; Can a nonterminal start leave the interval empty?\n(push 1)\n(assert "+or(empty)+")\n(check-sat)\n(pop 1)\n";
  const script=relationCertificate({header,states,steps,rules:[],operations:[]});
  const expected=solve(script,bounds).split("\n");
  requireThat(["sat","unsat"].includes(expected[0]) && same(expected.slice(1),["sat","unsat"]),"Unconfirmed interval induction");
  return {script,aligned:expected[0]==="unsat",proof:{digest:hash(script),expected}};
}
