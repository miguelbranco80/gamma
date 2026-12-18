// Fix an arbitrary live request and a future reply to that request. An
// exit can be ruled out if it starts disabled on every possible issue
// and no intervening stay can enable it. Enter retires old attempts,
// including on same-tag reentry. New sends are always new base cases.
// Stale replies don't run handlers. Ignoring and deferring do not change
// saved fields. Treat every stay as a potential survivor, even on a reply.
import { checkEffects } from "./decision-coverage.mjs";
import { and, or } from "./induction-logic.mjs";
import { requireThat } from "./load.mjs";
import { rename, solve } from "./source-prefix.mjs";

const limits={sites:8,exits:32,stays:32,bytes:4<<20};
const after=x=>rename(x,"after"), change=x=>rename(x,"change");
const equal=(a,b)=>"(= "+a+" "+b+")";
const not=x=>"(not "+x+")";
const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

function inventory(plan,h) {
  const [operation,reply]=h.event.split("::"),state=h.from;
  const schema=plan.states.find(s=>s.tag===state);
  if (!schema || schema.terminal || Object.keys(schema.slots).length || h.routes.length<2) return;
  const fields=Object.keys(schema.shape);
  if (!fields.length || fields.some(k=>k.includes("#") || !h.vars[k])) return;
  const issued=[],stays=[];
  for (const k of plan.handlers) for (const [i,r] of k.routes.entries()) {
    const exit={from:k.from,event:k.event,exit:i+1,line:r.line};
    if (!r.entered && r.to!==k.from) return;
    if (!r.entered && k.from===state) {
      if (stays.length>=limits.stays || fields.some(f=>!k.vars[f] || !r.updates[f])) return;
      stays.push({exit,k,r});
    }
    for (const [j,s] of r.sends.entries()) {
      if (s.operation!==operation) continue;
      // Don't omit a potentially matching issuer. Also retain every
      // simultaneous send and distinguish exits sharing a line.
      if (r.to!==state || s.when!=="true" || fields.some(f=>!r.updates[f]) ||
          Object.keys(s.slots).length || Object.keys(s.shape).some(f=>f.includes("#") || !s.fields[f])) return;
      issued.push({...exit,send:j+1,sendLine:s.line});
    }
  }
  if (issued.length) return {state,operation,reply,fields,issued,stays};
}

// Both hypothetical evaluations use the SAME eventual receipt and now.
// The intervening decision has its own payload, receipt and clock.
// A future accepted exchange must satisfy the ordinary immutable guard.
// Do not assume any proposed exclusion or link to an earlier saved field.
function enabled(h,route,{k,r},admission) {
  const links=[admission,change(k.domain),change(r.when)];
  for (const [key,id] of Object.entries(h.vars)) {
    if (key==="saved" || key.startsWith("saved.")) {
      links.push(equal(id,change(k.vars[key])),equal(after(id),change(r.updates[key])));
    } else {
      links.push(equal(id,after(id)));
      if (key.startsWith("start.")) links.push(equal(id,change(k.vars[key])));
    }
  }
  return and([...links,not(route.when),after(route.when)]);
}

export function liveReplyExits(plan,admitted,atIssue) {
  const {guards:g,assignments:a}=plan;
  if (plan.gaps.length || plan.joins.length || !g || g.checked!==g.branches || !a || a.unlisted ||
      !a.fields || a.checked!==a.fields || admitted.evidence.sites.length>limits.sites ||
      plan.handlers.some(h=>h.openGuard || h.ambient.bind || h.ambient.cancel)) return;
  checkEffects(plan);
  const cases=[],handlers=[...admitted.plan.handlers];
  if (admitted.plan.smt.length+2*plan.smt.length>limits.bytes) return;
  let terms=0,header=admitted.plan.smt+after(plan.smt)+change(plan.smt);
  for (const site of admitted.evidence.sites) {
    const i=site.handler,h=plan.handlers[i],active=inventory(plan,h);
    if (!active) continue;
    // The saved values match the issuing decision AT ISSUE only. Its
    // variables and assumptions must not constrain the current handler.
    const first=atIssue(active);
    const issue=first?.evidence.sites.find(s=>s.handler===i);
    if (!issue?.initial || issue.requests?.length!==active.issued.length) return;
    const origin=term=>rename(term,"origin"+i);
    header+=origin(first.plan.smt);
    if (header.length+terms>limits.bytes) return;
    for (const [j,r] of h.routes.entries()) {
      if (cases.length>=limits.exits) return;
      const possible=and([handlers[i].domain,r.when]);
      const base=origin(and([first.plan.handlers[i].domain,r.when]));
      const changes=[];
      terms+=possible.length+base.length;
      for (const stay of active.stays) {
        const step=enabled(h,r,stay,handlers[i].domain);
        if (header.length+(terms+=step.length)>limits.bytes) return;
        changes.push(step);
      }
      const goal={exit:j+1,line:r.line,to:r.to};
      cases.push({site,active,goal,when:r.when,possible,base,changes});
    }
  }
  if (!cases.length) return;
  const script=header+cases.map(c=>test(c.possible)+test(c.base)+test(or(c.changes))).join("");
  const answers=solve(script,limits).split("\n");
  requireThat(answers.length===3*cases.length && answers.every(x=>["sat","unsat","unknown"].includes(x)),
    "Incomplete live reply check");
  const checks=[];
  for (const [i,c] of cases.entries()) {
    if (answers[3*i]!=="sat" || answers[3*i+1]!=="unsat" || answers[3*i+2]!=="unsat") continue;
    const {site,goal,active,when}=c,h=handlers[site.handler];
    const name=h.from+" on "+h.event+" exit "+goal.exit;
    // Recheck each premise in the final state certificate even if
    // induction could have ruled the state out for another reason.
    checks.push({label:"Could "+name+" be taken at issue?",term:c.base});
    c.changes.forEach((term,j)=>checks.push({
      label:"Could "+name+" be enabled by "+JSON.stringify(active.stays[j].exit)+"?",term}));
    handlers[site.handler]={...h,domain:and([h.domain,not(when)])};
    (site.live??={issued:active.issued,stays:active.stays.map(s=>s.exit),blocked:[],limits}).blocked.push(goal);
  }
  if (checks.length) return {...admitted,plan:{...admitted.plan,handlers,smt:header},checks};
}
