// Can any successful route store inputs that break this view? Compare
// each possible write to a separate snapshot environment. An omitted
// field or an unknown tag allows additional models. No assumption that a
// preceding input or a history of service replies was actually feasible.
// Successful fresh writes validate the state, including the active sum
// payload. The separate arbitrary snapshot check cannot use that fact.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and,or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits={bytes:4<<20,sites:32,paths:1024,ms:6000};
const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

export function viewSites(plan,open) {
  const routes=Map.groupBy(plan.handlers.flatMap(h=>h.routes.map(r=>({h,r}))),x=>x.r.to);
  return open.map(target=>{
    const read=plan.snapshots.handlers[target.handler], site=read.sites[target.index];
    requireThat(site.safe && read.event===target.event && read.from===target.from &&
      target.label===site.label && target.line===site.line,"Inconsistent view site");
    const [state,tag]=read.from.split(".");
    return {target,read,site,tag,routes:routes.get(state)??[]};
  });
}

function check({target,read,site,routes,tag},plan,out,index,until,initial,events) {
  const row={target,paths:routes.length,status:"open"};
  try {
    requireThat(performance.now()<until,"View check budget exhausted");
    requireThat(routes.length && routes.length<=limits.paths,"Missing or excessive incoming routes");
    requireThat(!site.text,"String length needs a separate condition");
    const conditions=routes.map(({h,r})=>{
      const terms=[h.domain,h.valid,r.when,read.domain,read.committed??"true",site.when];
      if (initial) terms.push(initial.link(h));
      requireThat(terms.every(x=>typeof x==="string" && x.length),"Incomplete incoming conditions");
      // Only direct primitive cells. Nested sum payloads may have
      // arbitrary contents when the containing alternative is absent.
      if (!tag) for (const [field,x] of Object.entries(read.vars)) {
        if (!field.includes("#") && read.shape[field] && Object.hasOwn(r.updates,field))
          terms.push("(= "+x+" "+r.updates[field]+")");
      }
      return and(terms);
    });
    const active=or(conditions);
    const script="; "+target.label+" at line "+target.line+". Fresh decisions only.\n"+
      "; Any possible write, then any possible write followed by failure.\n"+
      plan.smt+plan.snapshots.smt+(initial?.header??"")+test(active)+test(and([active,"(not "+site.safe+")"]));
    const answers=solve(script,limits,2500).split("\n");
    requireThat(answers.length===2 && answers.every(a=>a==="unsat" || a==="sat"),"Incomplete solver response");
    if (answers[0]!=="sat" || answers[1]!=="unsat") {
      row.reason=answers[0]==="unsat"?"No incoming assignment":"A possible write remains";
      return row;
    }
    row.proof={digest:hash(script),expected:answers};
    if (initial) row.proof.requiresStartGuards=true;
    if (events?.length) row.proof.replyEvents=events;
    if (out) {
      row.proof.file="view-writes-"+index+".smt2";
      writeFileSync(join(out,row.proof.file),script,{flag:"wx"});
    }
    row.status="proved";
  } catch (e) {row.reason=e.message.slice(0,160);}
  return row;
}

export function viewSafety(plan,sites,out) {
  const until=performance.now()+limits.ms;
  const checks=sites.slice(0,limits.sites).map((s,i)=>check(s,plan,out,i,until));
  return {digest:plan.digest,checks,bounds:limits,skipped:sites.length-checks.length,
    scope:"The listed calculations after successful fresh decisions over validated inputs. No old rows, migration or recipient effects.",
    limits:"Assumes the compiler, state validation before commit, scalar and snapshot projections, and Z3. A possible assignment may never reach storage."};
}

export function guardedViews(report,plan,sites,out,prior) {
  const until=performance.now()+limits.ms;
  const {start,replies}=prior;
  if (start) report.startGuards=start.evidence;
  if (replies) report.replyGuards=replies;
  report.limits+=" Guarded proofs require the indicated checks and the same immutable context and issued request at execution.";
  const admitted=viewSites(prior.plan,sites.map(s=>s.target));
  report.checks=report.checks.map((row,i)=>{
    if (row.reason!=="A possible write remains") return row;
    // Preserve an existing proof with fewer assumptions. Never borrow
    // a guard from a sibling reply that writes to the same state.
    if (start) {
      row=check(sites[i],plan,out,i,until,start);
      if (row.status==="proved") return row;
    }
    if (!replies) return row;
    const events=[...new Set(replies.sites.filter(s=>admitted[i].routes.some(({h})=>
      h===prior.plan.handlers[s.handler])).map(s=>s.event))];
    if (!events.length) return row;
    row=check(admitted[i],prior.plan,out,i,until,undefined,events);
    if (!start || row.status==="proved") return row;
    return check(admitted[i],prior.plan,out,i,until,start,events);
  });
  return admitted;
}
