// Every accepted remote reply to a fresh instance refers to a command
// issued by some earlier decision. The earlier saved state, event and
// clock are independent. Only the command body and immutable context
// can link that decision to this particular reply check.
import { cells } from "./guard-terms.mjs";
import { and,or } from "./induction-logic.mjs";

export function requestAlternatives(plan,target,bind,earlier,limits,remaining) {
  if (!target.query.variables.some(v=>v.field.startsWith("request.")) ||
      plan.gaps.length || plan.smt.length>remaining) return;
  // Only copy definitions. Never impose an assertion for a decision
  // that may not have run, particularly on a different reply arm.
  if (plan.smt.split("\n").some(line=>line && !/^\((declare-const x\d+|define-fun t\d+) /.test(line))) return;
  const copy=(role,shape,terms)=>{
    const fields=cells(role,shape,terms);
    for (const value of fields.values()) value.term=earlier(value.term);
    return fields;
  };
  const options=[],sites=[];
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    if (s.operation!==target.operation) continue;
    if (s.kind!==(target.local?"local":target.readonly?"read":"write") || sites.length>=limits.sends) return;
    const body=bind(copy("request",s.shape,s.fields));
    const context=bind(copy("context",plan.context,h.vars));
    // Keep even an entirely opaque send as an alternative. Choosing
    // different origins for two fields could invent a new request.
    const required=[h.domain,h.valid,r.when,s.when];
    if (required.some(x=>typeof x!=="string" || !x.length)) return;
    options.push(and([...required.map(earlier),...context.tests,...body.tests]));
    sites.push({from:h.from,event:h.event,line:s.line,linked:body.linked});
  }
  if (!sites.some(s=>s.linked.length)) return;
  const header=earlier(plan.smt),condition=or(options);
  if (header.length+condition.length>remaining) return;
  return {header,condition,sites};
}
