// A handler may check against a saved copy which was wrong when it was
// made, or changed later. Remember the payload at the actual queue site.
// Forgetting an attempt, replacing it or claiming it never undoes a queue.
import {checkEffects} from "./decision-coverage.mjs";
import {and,holds,or} from "./induction-logic.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {payload} from "./reply-result.mjs";

export const wire=k=>k.split(".").map(wireKey).join(".");
export const limit={origins:4,handlers:8,fields:16,stores:64,bytes:8<<20,paths:256,
  search:{steps:9,paths:40,perGoal:10,goals:16,assignments:8,decisions:256}};
export const count="originCount";
export const memory=i=>"originField"+i;
export const pairKey=pair=>pair ? pair.input+"="+pair.sent : "repeat";

// A constant argument may have no state field to carry it. String
// literals already have integer names in this particular scalar plan.
function literal(sites,key) {
  const term=sites[0].fields[key];
  if (!sites.every(s=>s.fields[key]===term)) return;
  if (term==="true" || term==="false") return term==="true";
  const integer=term.replace(/^\(- (\d+)\)$/,"-$1");
  if (/^-?\d+$/.test(integer) && Number.isSafeInteger(Number(integer))) return Number(integer);
}

// A retry can visit the same state as the very first request. A field
// relation there is meaningful only after a write. The count itself is
// always checked independently, including at zero.
function comparisons(state,vars) {
  for (const {a,compare} of state?.facts??[]) if (compare)
    vars[a]=or(["(= "+vars[count]+" 0)",holds(vars,compare)]);
}

// A scalar plan can have a proper subset of the fields. Require the
// entire declared wire payload, even at rarely used queue sites.
export function coordinates(layout,type,root,shape) {
  const keys=Object.keys(shape).filter(k=>k===root || k.startsWith(root+"."));
  const fields=[...payload(layout,type)];
  requireThat(fields.length && fields.length<=limit.fields && keys.length===fields.length,
    "Incomplete receipt projection");
  return fields.map(([suffix,t])=>{
    const [key,duplicate]=keys.filter(k=>wire(k)===root+suffix);
    requireThat(key && !duplicate && shape[key]===t,"Ambiguous receipt field "+root+suffix);
    return {key,type:t};
  });
}

export function receiptModel(plan,p,operation) {
  checkEffects(plan);
  const l=p.layout, op=l.operations[operation];
  requireThat(!plan.gaps.length && p.info.digest===plan.digest && !p.machine.local &&
    op?.mode==="write" && !p.machine.keyedReplies?.size,"Incomplete receipt origin");
  const sites=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends)).filter(s=>s.operation===operation);
  requireThat(sites.length,"No original write");
  const fields=coordinates(l,op.payload,"sent",sites[0].shape);
  for (const s of sites) requireThat(s.kind==="write" && s.when &&
    same(fields,coordinates(l,op.payload,"sent",s.shape)) &&
    fields.every(f=>typeof s.fields[f.key]==="string"),"Different write shape");
  let header="; Count every "+operation+" queued in "+plan.digest+"\n"+plan.smt+
    "; originPick is an arbitrary zero-based queue position for this operation.\n"+
    "(declare-const originPick Int)\n(declare-const "+count+" Int)\n";
  for (const [i,{key,type}] of fields.entries()) {
    header+="; "+memory(i)+" = "+key+"\n(declare-const "+memory(i)+" "+(type==="Bool"?"Bool":"Int")+")\n";
  }
  const states=new Map(), steps=[];
  const start=Object.keys(plan.context);
  const constants=fields.map(f=>literal(sites,f.key));
  requireThat(start.every(k=>k==="start" || k.startsWith("start.")),"Unknown launch term");
  for (const {tag,shape} of plan.states) {
    const facts=[0,1].map(b=>({a:count,op:"==",b}));
    facts.push({a:count,op:"<=",b:1},{a:count,op:">=",b:1});
    for (const [i,f] of fields.entries()) {
      const compare=b=>facts.push({a:"originMatch"+facts.length,op:"==",b:true,compare:{a:memory(i),op:"==",b}});
      if (constants[i]!==undefined) compare(constants[i]);
      for (const [b,t] of Object.entries({...shape,...plan.context})) {
        if (t===f.type) compare(b);
      }
    }
    states.set(tag,{tag,excluded:true,facts});
  }
  let site=0;
  for (const h of plan.handlers) for (const r of h.routes) {
    requireThat(steps.length<limit.paths && states.has(r.to) && (h.from===null || states.has(h.from)) &&
      h.domain && h.valid && r.when,"Unknown receipt decision");
    const old=h.from===null?"0":count;
    const pre={...h.vars,[count]:old}, post={...r.updates,[count]:old};
    for (const k of start) post[k]=h.vars[k];
    for (const i of fields.keys()) pre[memory(i)]=post[memory(i)]=memory(i);
    for (const s of r.sends) if (s.operation===operation) {
      // Always remember the first queue until the selected one occurs.
      // Choosing k preserves queue k across every subsequent retry. Use
      // the running count so several writes in one decision are distinct.
      const n=post[count], take="originTake"+site;
      post[count]="originAfter"+site++;
      header+="; Queue at L"+s.line+"\n"+
        "(define-fun "+take+" () Bool (and "+s.when+" (or (= "+n+" 0) (= "+n+" originPick))))\n"+
        "(define-fun "+post[count]+" () Int (+ "+n+" (ite "+s.when+" 1 0)))\n";
      for (const [i,f] of fields.entries()) {
        const k=memory(i);
        post[k]="(ite "+take+" "+s.fields[f.key]+" "+post[k]+")";
      }
    }
    comparisons(states.get(h.from),pre);
    comparisons(states.get(r.to),post);
    const guard=and([h.domain,h.valid,r.when,"(>= "+old+" 0)"]);
    steps.push({h,r,guard,pre,post,id:"originStep"+steps.length});
  }
  return {states,steps,fields,header,operations:[],rules:[],sites:[...new Set(sites.map(s=>s.line))]};
}
