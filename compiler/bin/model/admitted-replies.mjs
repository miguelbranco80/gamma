// SQLite validates the specific retired request, immutable context and
// reply *before* invoking a remote handler. Only this handler can rely on
// those checks. Never import them into the ordinary rule-free graph.
import { guardCoverage } from "./guard-evidence.mjs";
import { guardPlan } from "./guard-provenance.mjs";
import { requestAlternatives } from "./request-alternatives.mjs";
import { cells,guardTerms } from "./guard-terms.mjs";
import { and } from "./induction-logic.mjs";
import { hash,requireThat } from "./load.mjs";

const limits={instances:64,literals:128,sends:128,bytes:1<<20};

// Keep the same SMT naming convention as the source plan. Prefix search
// must get independent copies even for two calls to this same handler.
function names(plan) {
  let next=0;
  for (const m of (plan.smt+(plan.snapshots?.smt??"")).matchAll(/\b[xt](\d+)\b/g)) next=Math.max(next,Number(m[1])+1);
  return ()=>{
    const table=new Map();
    return term=>term.replace(/\b(?:[xt]\d+|oldTyped|oldAccepts|newAccepts)\b/g,k=>{
      if (!table.has(k)) table.set(k,(k.startsWith("x")?"x":"t")+next++);
      return table.get(k);
    });
  };
}

export function admittedReplies(compiler,file,plan,p,{task=false}={}) {
  requireThat(p.info.digest===plan.digest,"Different reply and decision builds");
  const rules=p.layout.rules??[];
  // A paired task can still consume ordinary remote replies. The guard
  // inventory contains no local answer and supplies no queue assumptions.
  if ((p.machine.local && !(task && p.machine.local.role==="task")) || !rules.some(r=>r.reply)) return;
  const raw=guardPlan(compiler,[file,file]);
  requireThat(hash(raw.before)===plan.digest && raw.before===raw.after,"Different reply rule build");
  guardCoverage([p,p],raw.checks);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...raw.checks.flatMap(c=>c.query?.strings??[])])];
  const allocate=names(plan),sites=[];
  let header="";
  const handlers=plan.handlers.map((h,i)=>{
    const target=raw.checks.find(c=>c.reply && h.event===c.operation+"::"+c.reply);
    const q=target?.query;
    if (!q || q.queue || q.joins?.length) return h;
    requireThat(sites.length<limits.instances,"Too many reply guards");
    const shape=Object.fromEntries(Object.entries(h.shape).filter(([k])=>k==="input"||k.startsWith("input.")));
    const values=new Map([...cells("reply.value",shape,h.vars),...cells("context",plan.context,h.vars)]);
    const part=guardTerms(q,values,strings,limits.literals,allocate());
    header+=part.header;
    requireThat(header.length<=limits.bytes,"Reply guard budget exhausted");
    const request=requestAlternatives(plan,target,part.bind,allocate(),limits,limits.bytes-header.length);
    header+=request?.header??"";
    sites.push({handler:i,from:h.from,event:h.event,linked:part.linked,requests:request?.sites});
    return {...h,valid:and([h.valid,part.condition,request?.condition??"true"])};
  });
  if (!sites.length) return;
  return {plan:{...plan,handlers,strings,smt:plan.smt+header},evidence:{sites,limits}};
}
