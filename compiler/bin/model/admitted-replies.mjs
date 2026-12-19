// SQLite validates the specific retired request, immutable context and
// reply *before* invoking a remote handler. Only this handler can rely on
// those checks. Never import them into the ordinary rule-free graph.
import { liveReplyExits } from "./live-reply-exits.mjs";
import { guardCoverage } from "./guard-evidence.mjs";
import { guardPlan } from "./guard-provenance.mjs";
import { initialRequest,requestAlternatives } from "./request-alternatives.mjs";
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

export function admittedReplies(compiler,file,plan,p,{task=false,bindings}={}) {
  requireThat(p.info.digest===plan.digest,"Different reply and decision builds");
  const rules=p.layout.rules??[];
  // A paired task can still consume ordinary remote replies. The guard
  // inventory contains no local answer and supplies no queue assumptions.
  if ((p.machine.local && !(task && p.machine.local.role==="task")) || !rules.some(r=>r.reply)) return;
  const raw=guardPlan(compiler,[file,file]);
  requireThat(hash(raw.before)===plan.digest && raw.before===raw.after,"Different reply rule build");
  guardCoverage([p,p],raw.checks);
  return projectReplies(plan,raw.checks,false,undefined,bindings);
}

// The witness projection comes from a single checked module. Cross-check
// every guard against the separate wire inventory before using it. A local
// queue or paired machine needs a different induction.
export function witnessReplies(plan,{initial=false,live=false}={}) {
  const {operations,task}=plan.replySchema;
  if (!plan.replyGuards?.length || task || operations.some(o=>o.mode==="local")) return;
  const checks=plan.replyGuards.map(c=>{
    const targets=operations.filter(o=>o.operation===c.operation && o.tags.includes(c.reply));
    requireThat(targets.length===1 && ["read","write"].includes(targets[0].mode) && c.rules.length,
      "Missing guarded reply in the witness inventory");
    return {...c,readonly:targets[0].mode==="read"};
  });
  const launch=initial && initialRequest(plan);
  if (initial && !launch) return;
  const result=projectReplies(plan,checks,true,launch);
  if (initial && !result?.evidence.sites.some(s=>s.initial)) return;
  if (live && result?.evidence.sites.some(s=>!s.initial)) {
    const stronger=liveReplyExits(plan,result,({state,operation,reply,fields})=>
      projectReplies(plan,checks.filter(c=>c.operation===operation && c.reply===reply),true,{state,operation,fields}));
    return stronger ?? (initial ? result : undefined);
  }
  return result;
}

function projectReplies(plan,checks,witness=false,launch,bindings) {
  // State induction does not assume the full validator on saved fields.
  // Keep that discipline for each potential origin of a request as well.
  const origin=witness ? {...plan,handlers:plan.handlers.map(h=>({...h,valid:"true"}))} : plan;
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const allocate=names(plan),sites=[];
  let header="";
  const handlers=plan.handlers.map((h,i)=>{
    const target=checks.find(c=>c.reply && h.event===c.operation+"::"+c.reply);
    const q=target?.query;
    if (!q || q.queue || q.joins?.length) return h;
    requireThat(sites.length<limits.instances,"Too many reply guards");
    const shape=Object.fromEntries(Object.entries(h.shape).filter(([k])=>k==="input"||k.startsWith("input.")));
    const values=new Map([...cells("reply.value",shape,h.vars),...cells("context",plan.context,h.vars)]);
    const part=guardTerms(q,values,strings,limits.literals,allocate());
    if (witness) header+="; Fresh "+h.from+" on "+h.event+" after "+JSON.stringify(target.rules)+"\n";
    header+=part.header;
    requireThat(header.length<=limits.bytes,"Reply guard budget exhausted");
    let saved;
    if (launch && h.from===launch.state && target.operation===launch.operation) {
      requireThat(launch.fields.every(k=>h.vars[k]),"Missing saved value in reply");
      saved=Object.fromEntries(launch.fields.map(k=>[k,h.vars[k]]));
      header+="; Issuing decision and matching saved fields "+JSON.stringify(launch)+"\n";
    }
    const request=requestAlternatives(origin,target,part.bind,allocate(),limits,limits.bytes-header.length,
      saved,saved && h.from);
    requireThat(!saved || request,"Could not link the initial request");
    header+=request?.header??"";
    sites.push({handler:i,from:h.from,event:h.event,linked:part.linked,requests:request?.sites,
      ...witness ? {rules:target.rules} : {}, ...saved ? {initial:launch} : {}});
    const premise=witness ? "domain" : "valid";
    const checked={...h,[premise]:and([h[premise],part.condition,request?.condition??"true"])};
    // Optional input search only. Never constrain an induction by the
    // branch or attempt that a particular example intends to exercise.
    bindings?.set(checked,part.bind);
    return checked;
  });
  if (!sites.length) return;
  return {plan:{...plan,handlers,strings,smt:plan.smt+header},evidence:{sites,limits}};
}
