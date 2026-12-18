// Two projections of the same local question. The typed-source walk uses
// lexical names and the destination's validators. The decision projection
// uses saved updates and evaluation sites. Never let hints from one remove
// an input from the other. In particular, a site's safe test alone cannot
// justify the absence of a successful exit.
import {assignmentQuery,assignments} from "./assignment-query.mjs";
import {openingResidues,residueProof} from "./blocked-exit-residues.mjs";
import {checkEffects} from "./decision-coverage.mjs";
import {declarations} from "./guard-query.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {rename} from "./source-prefix.mjs";

const primitive=t=>["Int","Nat","Bool","Duration","Instant","String"].includes(t);
const test=term=>"(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const prior=i=>s=>rename(s.replace(/\bg(\d+)_/g,i?"p"+i+"_$1_":"p$1_"),i);
const savedKey=k=>k==="saved" || k.startsWith("saved.");

// In a finite prefix, pick the last entry from elsewhere or the last
// change to these saved fields. Init is an entry. Later self steps with
// identical values cannot change those fields or the launch context.
// Clocks, pending requests and delivery are unconstrained here. Unknown
// coordinates and possibly uncommittable predecessors stay in the union.
function after(h,all,kind,{field,prior}) {
  const cases=[];
  const selected=field?k=>k===field:savedKey;
  const saved=Object.keys(h.vars).filter(selected);
  for (const prev of all) {
    if (prev.r.to!==h.from) continue;
    const before=prev[kind],terms=[prior(before.selected)];
    for (const [key,id] of Object.entries(h.vars)) {
      const value=key.startsWith("start.")?prev.h.vars[key]:
        selected(key)?before.saved[key]:undefined;
      if (value!==undefined) terms.push("(= "+id+" "+prior(value)+")");
    }
    if (prev.h.from===h.from && saved.length &&
        saved.every(k=>prev.h.vars[k] && before.saved[k]!==undefined))
      terms.push(or(saved.map(k=>"(distinct "+h.vars[k]+" "+prior(prev.h.vars[k])+")")));
    cases.push(and(terms));
  }
  requireThat(cases.length,"Missing incoming routes");
  return or(cases);
}

export function exitQuery(plan,state,bytes) {
  checkEffects(plan);
  requireThat(!plan.assignmentSource.task && !plan.joins.length,"Only first-order scalar machine decisions");
  requireThat(plan.exitInventory.length<=128 && plan.smt.length<bytes,"Too many source routes");
  const sorts=declarations(plan),{handlers}=assignments(plan,false,true);
  // Equality classes must agree across handlers, including literals used
  // only by the typed-source walk. No string joins enter this fragment.
  const reference={...plan,sourceWords:[...plan.strings]};
  const entries=[],defs=[];
  for (const [i,h] of plan.handlers.entries()) {
    if (h.from!==state && !h.routes.some(r=>r.to===state)) continue;
    const item=handlers.find(x=>x.h===h);
    requireThat(item && !Object.keys(h.slots).length && Object.values(h.shape).every(primitive) &&
      !h.routes.some(r=>r.localReplies.length),"Incomplete scalar source at L"+h.line);
    const rows=new Map();
    assignmentQuery(reference,sorts,item,row=>rows.set(row.route,row));
    requireThat(rows.size===h.routes.length && rows.size>0,"Missing source exit at L"+h.line);
    const local=s=>s.replace(/\bg(\d+)\b/g,"g"+i+"_$1");
    const definitions=local(rows.values().next().value.definitions.join("\n"));
    requireThat(!definitions.includes("(appendText "),"Unsupported text calculation");
    defs.push(definitions);
    for (const r of h.routes) {
      const row=rows.get(r);
      requireThat(row && !Object.keys(row.saved).some(k=>k.includes("#")),"Unknown assignment at L"+r.line);
      const source={
        selected:local(and([...row.domain,row.path])),
        safe:local(row.live),
        saved:Object.fromEntries(Object.entries(row.saved).map(([k,v])=>[k,local(v)]))
      };
      const sites=h.sites.filter(s=>s.safe && !s.text && ["expression","value","validator","timeout"].includes(s.kind));
      const projection={
        selected:and([h.domain,h.valid,r.when]),
        safe:and(sites.map(s=>"(=> "+s.when+" "+s.safe+")")),
        saved:r.updates
      };
      entries.push({h,r,source,projection});
    }
  }
  const header=plan.smt+"\n"+defs.join("\n")+"\n";
  const residues=openingResidues(entries,state,header,bytes);
  const multi=entries.some(e=>e.h.from===state && Object.keys(e.h.vars).filter(savedKey).length>1);
  return questions({state,entries,header,residues,bytes,digest:plan.digest,timers:plan.timers,
    strings:reference.sourceWords},multi?residues.map(f=>f.field):[]);
}

function questions(args,fields) {
  const {state,entries,header,residues,bytes,digest,timers,strings}=args;
  const proof=residues.length && residueProof(entries,state,residues);
  // A self step may change unrelated data after the last change to a
  // counter. Keep the full predecessor AND a fresh witness per counter.
  // The latter shares only that value and the immutable launch context.
  const origins=[undefined,...fields].map((field,i)=>({field,prior:prior(i)}));
  const preamble="; Successful exit? "+digest+"\n"+header+
    origins.map(o=>o.prior(header)).join("")+(proof?proof.definitions:"");
  const exits=[];
  let script=preamble;
  for (const {h,r,source,projection} of entries) {
    if (h.from!==state || r.to===state) continue;
    const constraints=proof?[proof.at(h)]:[];
    const from=side=>origins.map(o=>after(h,entries,side,o));
    const typed=and([source.selected,...from("source"),...constraints]);
    const projected=and([projection.selected,...from("projection"),...constraints]);
    // An unsat success check proves BOTH the induction and absence of a
    // successful exit. The loss disjunct must remain outside the exit path.
    const success=(path,side)=>proof?or([proof.lost[side],path]):path;
    const both=and([typed,projected]);
    const row={from:state,event:h.event,to:r.to,line:r.line};
    script+="; "+state+" + "+h.event+" -> "+r.to+" L"+r.line+"\n"+
      "; Source path, source success, scalar path, scalar success, common path\n"+
      (proof?"; Each success question also asks for any counterexample to that projection's congruences.\n":"")+
      [typed,success(and([typed,source.safe]),"source"),projected,
        success(and([projected,projection.safe]),"projection"),both].map(test).join("");
    if (script.length>bytes && fields.length) return questions(args,[]);
    requireThat(script.length<=bytes,"Exit query limit");
    const timer=timers.find(t=>t.state===state && t.event===h.event);
    exits.push({row,h,both,minimum:timer?.delayMs??0,strings});
  }
  requireThat(exits.length>0 && exits.length<=16,"Expected one to sixteen exit routes");
  return {preamble,exits,script,residues};
}
