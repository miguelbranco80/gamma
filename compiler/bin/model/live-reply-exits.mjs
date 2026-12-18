// Fix an arbitrary live request and a future reply to that request. An
// exit can be ruled out if it starts disabled on every possible issue
// and no intervening stay can enable it. Enter retires old attempts,
// including on same-tag reentry. New sends are always new base cases.
// Stale replies don't run handlers. Ignoring and deferring do not change
// saved fields. Treat every stay as a potential survivor, even on a reply.
import { checkEffects } from "./decision-coverage.mjs";
import { retryIssuance } from "./retry-issuance.mjs";
import { and, holds, or } from "./induction-logic.mjs";
import { relationCandidates } from "./induction.mjs";
import { requireThat } from "./load.mjs";
import { rename, solve } from "./source-prefix.mjs";

const limits={sites:8,exits:32,stays:32,fields:32,relations:32,pruneMs:2000,bytes:4<<20};
const after=x=>rename(x,"after"), change=x=>rename(x,"change"), final=x=>rename(x,"final");
const equal=(a,b)=>"(= "+a+" "+b+")";
const not=x=>"(not "+x+")";
const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

function inventory(plan,h) {
  const [operation,reply]=h.event.split("::"),state=h.from;
  const schema=plan.states.find(s=>s.tag===state);
  if (!schema || schema.terminal || Object.keys(schema.slots).length || h.routes.length<2) return;
  const fields=Object.keys(schema.shape);
  if (!fields.length || fields.some(k=>k.includes("#") || !h.vars[k])) return;
  const issued=[],stays=[],elsewhere=new Set();
  for (const k of plan.handlers) for (const [i,r] of k.routes.entries()) {
    const exit={from:k.from,event:k.event,exit:i+1,line:r.line};
    if (!r.entered && r.to!==k.from) return;
    if (!r.entered && k.from===state) {
      if (stays.length>=limits.stays || fields.some(f=>!k.vars[f] || !r.updates[f])) return;
      stays.push({exit,k,r});
    }
    for (const [j,s] of r.sends.entries()) {
      if (s.operation!==operation) continue;
      // Any path from a different destination to this handler must
      // enter a state, retiring the attempt before this answer.
      if (r.to!==state) { elsewhere.add(r.to); continue; }
      // Don't omit a potentially matching issuer. Also retain every
      // simultaneous send and distinguish exits sharing a line.
      if (s.when!=="true" || fields.some(f=>!r.updates[f]) ||
          Object.keys(s.slots).length || Object.keys(s.shape).some(f=>f.includes("#") || !s.fields[f])) return;
      issued.push({...exit,send:j+1,sendLine:s.line});
    }
  }
  if (issued.length) return {state,operation,reply,fields,issued,stays,elsewhere:[...elsewhere]};
}

// Both hypothetical evaluations use the SAME eventual receipt and now.
// The intervening decision has its own payload, receipt and clock.
// A future accepted exchange must satisfy the ordinary immutable guard.
// Do not assume any proposed exclusion or link to an earlier saved field.
function enabled(h,bad,{k,r},admission,failure=bad) {
  const links=[admission,change(k.domain),change(r.when)];
  for (const [key,id] of Object.entries(h.vars)) {
    if (key==="saved" || key.startsWith("saved.")) {
      links.push(equal(id,change(k.vars[key])),equal(after(id),change(r.updates[key])));
    } else {
      links.push(equal(id,after(id)));
      if (key.startsWith("start.")) links.push(equal(id,change(k.vars[key])));
    }
  }
  return and([...links,not(bad),after(failure)]);
}

function optional(script,count,timeout) {
  if (!count) return;
  try {
    const answers=solve(script,limits,timeout).split("\n");
    if (answers.length===count && answers.every(x=>["sat","unsat","unknown"].includes(x))) return answers;
  } catch { /* Keep prior proofs if the optional search is unavailable. */ }
}

const scope="Only if the same reply, clock and context can enable this exit";

// A group of relations can be inductive even when no member works alone.
// Start only with candidates established on issue. Remove every relation
// a stay can break. Check the survivors AGAIN under the weaker premise.
// A broken exit condition itself cannot be repaired by weakening it.
function prune(header,pending,found) {
  const until=performance.now()+limits.pruneMs;
  let remaining=limits.bytes;
  // Every unfinished group strictly shrinks.
  for (let round=1;pending.size && remaining>header.length;round++) {
    let script=header,count=0;
    const jobs=[];
    for (const [c,candidates] of pending) {
      if (found.has(c) || candidates.length<2) continue;
      const {h,admission}=candidates[0];
      const failures=[c.when,...candidates.map(t=>not(holds(h.vars,t.fact)))];
      const bad=or(failures);
      const changes=failure=>c.active.stays.map(stay=>enabled(h,bad,stay,admission,failure));
      const block=failures.map(f=>test(or(changes(f)))).join("");
      if (script.length+block.length>remaining) continue;
      script+=block;
      jobs.push({c,candidates,changes,bad,offset:count});
      count+=failures.length;
    }
    const left=Math.floor(until-performance.now());
    if (left<=0) return;
    const answers=optional(script,count,left);
    if (!answers) return;
    remaining-=script.length;
    pending.clear();
    for (const {c,candidates,changes,bad,offset} of jobs) {
      if (answers[offset]!=="unsat") continue;
      const kept=candidates.filter((_,j)=>answers[offset+j+1]==="unsat");
      if (kept.length!==candidates.length) { pending.set(c,kept); continue; }
      // The final certificate checks the entire conjunction at issue
      // and after every stay, independent of all pruning decisions.
      const base=c.atIssue(and([kept[0].possible,bad]));
      const goal={...c.goal,supportingFacts:kept.map(t=>t.fact),pruningRounds:round,scope};
      found.set(c,{...c,base,changes:changes(bad),goal});
    }
  }
}

// If a stay could enable the exit from an arbitrary stored value, try
// supporting relations from the usual state vocabulary. The bad
// condition is now "the exit is enabled OR the relation fails". Check
// that whole condition at issue and across each stay, including changes
// to fields the reply never reads. Never assume a learned state fact.
// Fix a hypothetical final value that would take the exit. Only the
// future answer, context and clock are shared with this value. A real
// violation must supply one such final value. Other answers (e.g. a
// receipt that could never activate the exit) need no supporting fact.
function strengthen(plan,admitted,header,open) {
  let script=header;
  const trials=[];
  for (const c of open) {
    const i=c.site.handler,h=plan.handlers[i],shape=plan.states.find(s=>s.tag===h.from).shape;
    if (Object.keys(plan.context).length+c.active.fields.length>limits.fields) continue;
    const possible=and([final(c.when),...Object.entries(h.vars)
      .filter(([k])=>k!=="saved" && !k.startsWith("saved.")).map(([,id])=>equal(id,final(id)))]);
    const admission=and([admitted.plan.handlers[i].domain,possible]);
    for (const fact of relationCandidates(plan.context,shape,[],[])) {
      if (trials.length===limits.relations) break;
      if (typeof fact.b!=="string" || !h.vars[fact.a] || !h.vars[fact.b]) continue;
      const bad=or([c.when,not(holds(h.vars,fact))]);
      const base=c.atIssue(and([possible,bad]));
      const changes=c.active.stays.map(stay=>enabled(h,bad,stay,admission));
      const query=test(base)+test(or(changes));
      if (script.length+query.length>limits.bytes) break;
      script+=query;
      trials.push({c,fact,base,changes,h,admission,possible});
    }
  }
  const answers=optional(script,2*trials.length);
  if (!answers) return [];
  const found=new Map(),eligible=[];
  for (const [j,t] of trials.entries()) {
    const {c,fact,base,changes}=t;
    if (answers[2*j]!=="unsat" || found.has(c)) continue;
    if (answers[2*j+1]==="unsat") found.set(c,{...c,base,changes,goal:{...c.goal,support:fact,scope}});
    else if (answers[2*j+1]==="sat") eligible.push(t);
  }
  prune(header,Map.groupBy(eligible,t=>t.c),found);
  return [...found.values()];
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
    if (site.initial) continue; // Already linked by the sole-launch proof.
    const i=site.handler,h=plan.handlers[i],active=inventory(plan,h);
    if (!active) continue;
    // The saved values match the issuing decision AT ISSUE only. Its
    // variables and assumptions must not constrain the current handler.
    const first=atIssue(active);
    const issue=first?.evidence.sites.find(s=>s.handler===i);
    if (!issue?.initial || issue.requests?.length!==active.issued.length) return;
    const origin=term=>rename(term,"origin"+i);
    const original=bad=>origin(and([first.plan.handlers[i].domain,bad]));
    header+=origin(first.plan.smt);
    if (header.length+terms>limits.bytes) return;
    for (const [j,r] of h.routes.entries()) {
      if (cases.length>=limits.exits) return;
      const possible=and([handlers[i].domain,r.when]);
      const base=original(r.when);
      const changes=[];
      terms+=possible.length+base.length;
      for (const stay of active.stays) {
        const step=enabled(h,r.when,stay,handlers[i].domain);
        if (header.length+(terms+=step.length)>limits.bytes) return;
        changes.push(step);
      }
      const goal={exit:j+1,line:r.line,to:r.to};
      const source={reply:h,requests:issue.requests,header:first.plan.smt,
        adverse:and([first.plan.handlers[i].domain,r.when])};
      cases.push({site,active,goal,when:r.when,possible,base,changes,atIssue:original,source});
    }
  }
  if (!cases.length) return;
  const script=header+cases.map(c=>test(c.possible)+test(c.base)+test(or(c.changes))).join("");
  const answers=solve(script,limits).split("\n");
  requireThat(answers.length===3*cases.length && answers.every(x=>["sat","unsat","unknown"].includes(x)),
    "Incomplete live reply check");
  const checks=[],direct=[],open=[],retry=[];
  for (const [i,c] of cases.entries()) {
    if (answers[3*i]!=="sat") continue;
    if (answers[3*i+1]==="sat" && answers[3*i+2]==="unsat") retry.push(c);
    if (answers[3*i+1]!=="unsat") continue;
    if (answers[3*i+2]==="unsat") direct.push(c);
    else if (answers[3*i+2]==="sat") open.push(c);
  }
  const extra=open.length?final(plan.smt):"";
  const supported=strengthen(plan,admitted,header+extra,open);
  if (supported.length) header+=extra;
  const extraIssues=retryIssuance(plan,header,retry);
  if (extraIssues) header+=extraIssues.header;
  for (const c of [...direct,...supported,...(extraIssues?.selected??[])]) {
    const {site,goal,active,when}=c,h=handlers[site.handler];
    const support=goal.support??goal.supportingFacts;
    const bad="enable "+h.from+" on "+h.event+" exit "+goal.exit+
      (support?" or violate "+JSON.stringify(support)+" within scope":"");
    // Recheck each premise in the final state certificate even if
    // induction could have ruled the state out for another reason.
    if (c.priorChecks) c.priorChecks.forEach((term,j)=>checks.push({
      label:"Could "+JSON.stringify(goal.priorIssues.incoming[j])+
        (goal.priorIssues.validator?" break the saved validator or":"")+" allow a request that would "+bad+"?",term}));
    else checks.push({label:"Could the issuing decision "+bad+"?",term:c.base});
    c.changes.forEach((term,j)=>checks.push({
      label:"Could "+JSON.stringify(active.stays[j].exit)+" "+bad+"?",term}));
    handlers[site.handler]={...h,domain:and([h.domain,not(when)])};
    (site.live??={issued:active.issued,otherDestinations:active.elsewhere,
      stays:active.stays.map(s=>s.exit),blocked:[],limits}).blocked.push(goal);
  }
  if (checks.length) return {...admitted,plan:{...admitted.plan,handlers,smt:header},checks};
}
