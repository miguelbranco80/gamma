// Every accepted remote reply to a fresh instance refers to a command
// issued by some earlier decision. Ordinarily only the command body
// and immutable context can link that decision to this reply check.
import { checkEffects } from "./decision-coverage.mjs";
import { cells } from "./guard-terms.mjs";
import { and,or } from "./induction-logic.mjs";

// A narrow exception for fresh instances. Every initial exit issues a
// single call and saves fields on that same exit. No later decision can
// keep, restore or replace this state, or issue a competing call. Ignored
// deliveries can retire work but cannot change the saved value or issue
// a new command. Reclaiming a read preserves its payload.
export function initialRequest(plan) {
  const {guards,assignments,handlers:[start,...later]}=plan;
  if (plan.gaps.length || !guards || guards.checked!==guards.branches ||
      !assignments || !assignments.fields || assignments.checked!==assignments.fields ||
      assignments.unlisted || start.from!==null || start.event!==null || !start.routes.length) return;
  const state=start.routes[0].to, operation=start.routes[0].sends[0]?.operation;
  if (!operation || plan.handlers.some(h=>h.openGuard || h.ambient.bind || h.ambient.cancel) ||
      later.some(h=>!h.from || h.routes.some(r=>r.to===state || r.sends.some(s=>s.operation===operation)))) return;
  checkEffects(plan);
  const stored=plan.states.find(s=>s.tag===state);
  if (!stored || stored.terminal || Object.keys(stored.slots).length) return;
  const fields=Object.keys(stored.shape);
  const row=assignments.rows.find(r=>r.at==="init L"+start.line);
  if (!fields.length || fields.some(k=>k.includes("#")) || row?.difference!=="unsat" ||
      row.groups.some(g=>g.domain!=="sat")) return;
  const slots=row.groups.flatMap(g=>g.slots),exits=[];
  for (const [i,r] of start.routes.entries()) {
    const [s]=r.sends;
    if (r.to!==state || !r.entered || r.sends.length!==1 || r.localReplies.length ||
        s.operation!==operation || s.when!=="true" || Object.keys(s.slots).length) return;
    const covered=(key,send)=>slots.some(x=>x.exit===i+1 && x.to===state && x.line===r.line &&
      x.represented && x.field===key && (send ? x.send===1 && x.operation===operation : !x.send));
    if (fields.some(k=>!r.updates[k] || !covered(k,false)) ||
        Object.keys(s.shape).some(k=>!s.fields[k] || !covered(k,true))) return;
    exits.push({exit:i+1,line:r.line,send:s.line});
  }
  return {state,operation,fields,init:start.line,exits};
}

export function requestAlternatives(plan,target,bind,earlier,limits,remaining,saved,into) {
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
    // A live request can only survive stays in the destination state
    // of its issuing transition. Keep every origin in ordinary checks.
    if (saved && into && r.to!==into) continue;
    if (s.kind!==(target.local?"local":target.readonly?"read":"write") || sites.length>=limits.sends) return;
    const body=bind(copy("request",s.shape,s.fields));
    const context=bind(copy("context",plan.context,h.vars));
    // Keep even an entirely opaque send as an alternative. Choosing
    // different origins for two fields could invent a new request.
    const required=[h.domain,h.valid,r.when,s.when];
    if (required.some(x=>typeof x!=="string" || !x.length)) return;
    // Bind the command and the saved values inside the SAME alternative.
    // Never carry the old clock, raw input or attempt number into this step.
    const links=Object.entries(saved??{}).map(([k,v])=>"(= "+v+" "+earlier(r.updates[k])+")");
    if (saved && body.linked.length!==Object.keys(s.shape).length) return;
    options.push(and([...required.map(earlier),...context.tests,...body.tests,...links]));
    const prior=saved && h.from===into && Object.keys(saved).every(k=>h.vars[k]) ?
      Object.fromEntries(Object.keys(saved).map(k=>[k,earlier(h.vars[k])])) : undefined;
    sites.push({from:h.from,event:h.event,line:s.line,linked:body.linked,...prior?{prior}:{}});
  }
  if (!sites.some(s=>s.linked.length)) return;
  const header=earlier(plan.smt),condition=or(options);
  if (header.length+condition.length>remaining) return;
  return {header,condition,sites};
}
