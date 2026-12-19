// One identity for each string and deterministic concatenation. All
// mathematical UTF-16 words, even oversized ones, have identities. Only
// representable words may be supplied to a runtime exchange. Every actual
// concatenation is one interpretation of these uninterpreted functions.
// No injectivity, associativity or unguarded success is assumed.
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { active,eq,fields,implies } from "./graph.mjs";

export const declarations = `(declare-fun appendText (Int Int) Int)
(declare-fun availableText (Int) Bool)
(define-fun fitsText ((a Int) (b Int)) Bool (availableText (appendText a b)))
`;

const append = (left,right)=>"(appendText "+left+" "+right+")";

// A runtime rule receives values already constructed by a proposal.
// This fact must never be a premise for checking the construction itself.
export function present(p) {
  if (!p.joins?.length) return "true";
  const fields = Object.fromEntries(p.inputs.map(v=>[v.field,v.id]));
  return and(p.inputs.filter(v=>v.type === "string")
    .map(v=>implies(active(fields,v.field),"(availableText "+v.id+")")));
}

export function words(plan) {
  // The operands of each compiler-generated result precede it. Defining
  // the fresh result unconditionally is safe even for inactive arms. We
  // do not assert that the expression ran or that it fit.
  const inputs = new Set(plan.handlers.flatMap(h=>Object.values(h.vars)));
  const seen = new Set();
  let definitions = "";
  for (const [result,a,b] of plan.joins) {
    requireThat(/^x\d+$/.test(result) && !inputs.has(result) && !seen.has(result),
      "Join result is not fresh");
    seen.add(result);
    definitions += "(assert "+eq(result,append(a,b))+")\n";
  }
  // Mine expressions over immutable fields and literals as proposals
  // for state invariants. Dropping a pattern only weakens discovery.
  const names = new Map(plan.strings.map((_,i)=>[String(i),{name:"literal "+i,read:()=>String(i)}]));
  for (const h of plan.handlers) for (const [k,id] of Object.entries(h.vars))
    if (k.startsWith("start.") && fields(h)[k] === "String") names.set(id,{name:k,read:v=>v[k]});
  const patterns = new Map();
  for (const [id,a,b] of plan.joins) {
    const left = names.get(a), right = names.get(b);
    if (!left || !right || left.name.length+right.name.length > 160) continue;
    const name = "("+left.name+" + "+right.name+")";
    const read = v=>append(left.read(v),right.read(v));
    names.set(id,{name,read});
    if (patterns.size < 16) patterns.set(name,read);
  }
  function candidates(field,when) {
    return [...patterns].map(([name,read])=>({name:field+" = "+name,
      test:v=>implies(when(v),eq(v[field],read(v)))}));
  }
  function facts(state) {
    return Object.entries(fields(state)).filter(([,type])=>type === "String")
      .flatMap(([k])=>candidates(k,v=>active(v,k)));
  }
  return {definitions,facts,candidates};
}
