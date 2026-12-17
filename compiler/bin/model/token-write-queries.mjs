// The two questions use different universes. Across runs each side
// chooses any issuing site independently, including a retry. Within one
// run an arbitrary earlier occurrence must survive every intervening step.
import { and, or, invariant } from "./induction-logic.mjs";
import { requireThat } from "./load.mjs";
import { model as assignment } from "./solver-values.mjs";
import { rename } from "./source-prefix.mjs";
import { before, marked, prior, sort, value } from "./token-write-history.mjs";

const eq = (x,y)=>"(= "+x+" "+y+")";
const neq = (x,y)=>"(distinct "+x+" "+y+")";
const test = expr=>"(push 1)\n(assert "+expr+")\n(check-sat)\n(pop 1)\n";
const label = ({h,r,s})=>(h.from===null ? "init" : h.from+" on "+h.event)+" -> "+r.to+" L"+s.line;
const fits = ({h,r},run)=>h.from===run.from && h.event===run.event && r.to===run.to;

export function writerQuery(plan,job,model,a,b,field,stable) {
  const {sites,fields,shape,nested,operation}=job;
  const {states,history,frozen}=model;
  const across=field!==undefined;
  const context=Object.entries(plan.context).filter(([k])=>!k.includes("#"));
  requireThat(!across || job.scalars.includes(field),"Only a separate scalar can be the target");
  const title=across ? "Independent instances, any two writes" : "An earlier and later write in one instance";
  let header="; "+title+" of "+operation+"\n; Build "+plan.digest+"\n; Uses history SHA256 "+history.proof.digest+"\n"+
    rename(plan.smt,0)+rename(across ? plan.smt : model.header,1);
  const name=(i,k)=>"out"+i+"_"+fields.indexOf(k);
  for (const i of [0,1]) for (const k of fields) {
    header+="; "+name(i,k)+" = "+k+"\n(declare-const "+name(i,k)+" "+sort(shape[k])+")\n";
  }
  const examples=[], strings=[...plan.strings];
  for (const [i,run] of [a,b].entries()) for (const k of fields) {
    let v=value(run.call.payload,k);
    if (shape[k]==="String") {
      requireThat(typeof v==="string","Missing observed string");
      if (!strings.includes(v)) strings.push(v);
      v=strings.indexOf(v);
    } else if (shape[k]==="Bool") requireThat(typeof v==="boolean","Missing observed boolean");
    else requireThat(Number.isSafeInteger(v),"Missing observed number");
    examples.push(eq(name(i,k),typeof v==="number" && v<0 ? "(- "+(-v)+")" : v));
  }
  function choices(group,options) {
    const selected=[];
    for (const [j,{title,when,example}] of options.entries()) {
      const id=group+"_"+j;
      header+="; "+title+"\n(define-fun "+id+" () Bool "+when+")\n";
      if (example) selected.push(id);
    }
    header+="(assert "+or(options.map((_,j)=>group+"_"+j))+")\n";
    examples.push(or(selected));
  }
  const pre=(h,seen=false)=>seen ? invariant(states.get(marked(h.from)),{...h.vars,...frozen}) :
    invariant(states.get(h.from),h.vars);
  const output=(i,s)=>fields.map(k=>eq(name(i,k),s.fields[k]));
  if (across) {
    for (const [i,run] of [a,b].entries()) {
      choices("issue"+i,sites.map(site=>{
        const {h,r,s}=site;
        return {title:label(site),example:fits(site,run),
          when:rename(and([h.domain,pre(h),r.when,s.when,...output(i,s)]),i)};
      }));
      // If every payload in one run equals its first, the same observed
      // tuple must ALSO be possible at some first site. Choose a separate
      // prefix for each side, without equating any inputs or clocks.
      if (stable) {
        requireThat(stable.status==="identical" && stable.proof?.requires===history.proof.digest,
          "Cannot restrict writes to the first payload");
        header+="; Uses within-run equality SHA256 "+stable.proof.digest+"\n"+rename(plan.smt,i+2);
        choices("first"+i,sites.map(site=>{
          const {h,r,s}=site;
          const unseen=h.from===null ? "true" : invariant(states.get(before(h.from)),h.vars);
          return {title:label(site),example:true,
            when:rename(and([h.domain,pre(h),unseen,r.when,s.when,...output(i,s)]),i+2)};
        }));
      }
    }
  } else {
    // An earlier call must fit an actual issuing equation at these
    // immutable start values. This preserves recomputed fields without
    // guessing which arithmetic identities to carry through the loop.
    // No start fields are shared by the across-run question above.
    for (const [i,[k,t]] of context.entries()) {
      header+="; x4_"+i+" = "+k+"\n(declare-const x4_"+i+" "+sort(t)+")\n";
    }
    const fixed=h=>context.map(([k],i)=>eq("x4_"+i,h.vars[k]));
    choices("earlier",sites.map(site=>{
      const {h,r,s}=site;
      return {title:label(site),example:fits(site,a),
        when:rename(and([h.domain,pre(h),r.when,s.when,...fixed(h),...output(0,s)]),0)};
    }));
    const options=[];
    for (const site of sites) {
      const {h,r,s,index}=site;
      const now=[h.domain,r.when,s.when,...fixed(h),...output(1,s)];
      if (h.from!==null) options.push({title:"Earlier decision, then "+label(site),
        example:a.step<b.step && fits(site,b),
        when:and([...now,pre(h,true),...fields.map(k=>eq(name(0,k),frozen[prior(k)]))])});
      // A history switch happens at the end of a decision. Compare
      // co-issued sends separately, in their actual instruction order.
      for (const first of sites) if (first.r===r && first.index<index) {
        options.push({title:label(first)+" then "+label(site)+" in one decision",
          example:a.step===b.step && fits(first,a) && fits(site,b),
          when:and([...now,pre(h),first.s.when,...output(0,first.s)])});
      }
    }
    choices("repeat",options.map(o=>({...o,when:rename(o.when,1)})));
  }
  // Observations are used only for a satisfiable control. They are
  // popped before looking for a countermodel to the general assertion.
  header+="; Do both complete SQLite payloads fit?\n"+test(and(examples));
  const different=held=>and([...held.map(k=>eq(name(0,k),name(1,k))),neq(name(0,field),name(1,field))]);
  const mismatch=or(fields.map(k=>neq(name(0,k),name(1,k))));
  function certify(held=nested) {
    if (!across) return header+"; Can any payload member differ?\n"+test(mismatch);
    requireThat(held.length && held.every(k=>nested.includes(k)),"Missing record premise");
    return header+"; Same "+held.join(", ")+", different "+field+"?\n"+test(different(held));
  }
  function singletons() {
    return header+nested.map(k=>test(different([k]))).join("");
  }
  // A possible violating launch is only a suggestion for another
  // concrete history. No symbolic saved state becomes a test fixture.
  function hints(ask) {
    const variables=context.flatMap(([field,t],i)=>["Int","Nat"].includes(t) ?
      [{field,id:"x4_"+i,type:"number"}] : []);
    if (across || !variables.length) return;
    const text=ask(header+"(assert "+mismatch+")\n(check-sat)\n(get-value ("+
      variables.map(v=>v.id).join(" ")+"))\n");
    if (text.startsWith("sat\nsat\n")) return assignment({variables},text.slice(8));
  }
  return {certify,singletons,hints};
}
