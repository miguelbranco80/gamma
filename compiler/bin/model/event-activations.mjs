// Every command in this inventory belongs to one source exit. A zero
// bit is a required absence, not permission to omit a troublesome guard.
import { isolated } from "../core/solver.mjs";
import {and} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

export const activationLimits={sites:8,exits:8,questions:24,bytes:4<<20,ms:6000};
const no=x=>"(not "+x+")";
const included=(mask,i)=>!!(mask & (1<<i));
const exact=(terms,mask)=>and(terms.map((t,i)=>included(mask,i)?t:no(t)));
export function activation(h,index,mask) {
  const r=h.routes[index], all=r.sends;
  requireThat(h.routes.length<=activationLimits.exits && all.length<=activationLimits.sites &&
    Number.isSafeInteger(mask) && mask>0 && mask<2**all.length &&
    all.every(s=>s.when) && h.routes.every(r=>r.when),"Invalid caller activation");
  const on=i=>included(mask,i);
  const group=all.filter((_,i)=>on(i));
  const inactive=all.filter((_,i)=>!on(i)).map(({operation,line})=>({operation,line}));
  const active=and([r.when,exact(all.map(s=>s.when),mask)]);
  return {group,active,inactive};
}

export function partitionError(h) {
  const count=h.routes.map(r=>"(ite "+r.when+" 1 0)").join(" ");
  return and([h.domain,h.valid,no("(= 1 (+ "+count+"))")]);
}

// This batch only selects questions. Each certificate checks the actual
// conditions again. Exclude the full group already tried by inspectSingles.
export function* activationCandidates(plan,h,p,stats,full) {
  const guarded=new Set(p.layout.rules.filter(r=>!r.reply && !r.from).map(r=>r.operation));
  for (const [index,r] of h.routes.entries()) {
    if (full()) { stats.truncated=true; return; }
    const all=r.sends;
    if (!all.length || !all.some(s=>guarded.has(s.operation))) continue;
    if (all.length>activationLimits.sites || h.routes.length>activationLimits.exits) {
      stats.truncated=true;
      continue;
    }
    if (new Set(all.map(s=>s.operation)).size!==all.length) continue;
    const fixed=all.reduce((bits,s,i)=>s.when==="true" ? bits | (1<<i) : bits,0);
    const masks=[];
    for (let mask=2**all.length-1;mask>0;mask--) {
      if ((mask & fixed)!==fixed) continue;
      if (h.routes.length===1 && all.length>1 && mask===2**all.length-1) continue;
      const group=all.filter((_,i)=>included(mask,i));
      if (group.every(s=>guarded.has(s.operation))) masks.push({mask,count:group.length});
    }
    if (!masks.length) continue;
    masks.sort((a,b)=>b.count-a.count);
    requireThat(h.domain && h.valid && r.when && all.every(s=>s.when),"Missing decision conditions");
    // Name each predicate once. The number of masks must not multiply
    // the size of an arbitrarily large activation expression.
    const names=all.map((_,i)=>"enabled"+i);
    const script="(assert "+and([h.domain,h.valid,r.when])+")\n"+
      all.map((s,i)=>"(define-fun "+names[i]+" () Bool "+s.when+")\n").join("")+
      masks.map(m=>isolated(exact(names,m.mask))).join("");
    stats.masks+=masks.length;
    const answers=solve(plan.smt+script,activationLimits).split("\n");
    requireThat(answers.length===masks.length && answers.every(a=>a==="sat" || a==="unsat"),
      "Incomplete caller activation search");
    for (const [i,{mask}] of masks.entries()) if (answers[i]==="sat") yield {index,mask};
  }
}
