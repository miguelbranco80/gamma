// Some typed payloads cannot occur with a pending request on a fresh
// instance. Only narrow a reply if an induction over every incoming
// transition removes an exit or an activation. Never use search failure.
import { sourceSteps,not as no } from "../core/graph.mjs";
import { inductiveStep } from "../core/preservation.mjs";
import { isolated as query } from "../core/solver.mjs";
import {formulaReader} from "./decision-formula.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {dependencies} from "./numeric-thresholds.mjs";
import {conditionTerm} from "./reply-conditions.mjs";
import {outstanding,pendingFlag} from "./reply-outstanding.mjs";
import {solve} from "./source-prefix.mjs";


// No creation, entry or stay can be the first to set this tag. Include
// even unreachable incoming routes and do not assume any other invariant.
function absent(plan,h,field) {
  const enter=[],bad=[];
  for (const {h:k,r,post,guard} of sourceSteps(plan)) if (r.to===h.from) {
    const prior=k.from===h.from, next=post[field];
    if (!k.domain || !k.valid || !next || !r.when || prior && (!k.vars[field] || k.slots[field]!=="Bool")) return;
    const {at,good}=inductiveStep(prior?no(k.vars[field]):"true",and([guard,k.valid]),no(next));
    if (!prior) enter.push(at);
    bad.push(and([at,no(good)]));
  }
  if (enter.length) return "; Fresh only · no first "+field+" in "+h.from+"\n"+query(or(enter))+query(or(bad));
}

export function freshDomain(plan,h,limits) {
  const conditional=h.routes.some(r=>r.sends.some(s=>s.when!=="true"));
  if (!conditional && h.routes.length===1) return;
  const run=body=>solve(plan.smt+body,limits);
  const terms=[],fresh={},expected=[];
  let proof="";
  const effects=h.routes.flatMap(r=>[r.when,...r.sends.filter(s=>s.when!=="true").map(s=>and([r.when,no(s.when)]))]);
  function include(term,body) {
    // A stronger hypothesis that removes nothing would needlessly
    // restrict the scope of an ordinary single-decision rule.
    const tests=effects.flatMap(effect=>{
      const enabled=and([h.domain,h.valid,effect]);
      return [query(enabled),query(and([enabled,term]))];
    });
    const answers=run(tests.join("")).split("\n");
    if (!effects.some((_,i)=>answers[2*i]==="sat" && answers[2*i+1]==="unsat")) return false;
    proof+=body;
    terms.push(term);
    expected.push("sat","unsat");
    return true;
  }
  if (Object.keys(h.slots).some(k=>k.endsWith(".#isSome"))) {
    const live=outstanding(plan,{state:h.from,operation:h.event.split("::")[0],hs:[h]},run);
    if (live.field && include(h.vars[live.field],live.proof)) fresh.liveFlag=live.field;
  }
  const candidates=Object.keys(h.slots).filter(k=>/^saved(?:\.\w+)*\.#is_\w+$/.test(k) && h.vars[k]);
  for (const field of candidates.slice(0,8)) {
    const body=absent(plan,h,field);
    if (body && run(body)==="sat\nunsat" && include(no(h.vars[field]),body)) (fresh.absent??=[]).push(field);
  }
  const flags=dependencies(plan.smt)(h,effects).filter(([field,type])=>type==="Bool" &&
    field!==fresh.liveFlag && /^saved(?:\.\w+)*(?:\.#isSome)?$/.test(field));
  for (const [field] of flags.slice(0,8)) {
    const fact=pendingFlag(plan,h,field,run);
    if (!fact) continue;
    const term=fact.flag.value?h.vars[field]:no(h.vars[field]);
    if (include(term,fact.proof)) (fresh.pending??=[]).push(fact.flag);
  }
  if (terms.length) return {handler:{...h,valid:and([h.valid,...terms])},fresh,proof,expected};
}

// One unconditional exit may send only a subset of its requests.
// Retain their original positions, including repeated operations. The
// final proof compares each mask with the exact source enablement terms.
export function remoteSites(plan,h,check) {
  const [r]=h.routes;
  requireThat(h.event?.includes("::") && h.routes.length===1 && r.when==="true" &&
    r.sends.length>0 && r.sends.length<=4,"Conditional requests need one direct remote exit");
  const reader=formulaReader(plan,h);
  const keys=r.sends.map(s=>{
    if (s.when==="true") return;
    const tests=reader.path(s.when).filter(x=>x!==true), [test]=tests;
    requireThat(tests.length===1 && test?.[0]==="field" && test[1].endsWith(".#isSome") &&
      test[2]==="boolean","Expected a saved presence test on each conditional request");
    return test[1];
  });
  const flags=[...new Set(keys.filter(Boolean))];
  const masks=Array.from({length:2**flags.length},(_,mask)=>{
    const yes=k=>!!(mask&(1<<flags.indexOf(k)));
    const all=flags.map(left=>({left,type:"Bool",op:yes(left)?"==":"!=",literal:true}));
    return {to:0,condition:{all},sites:keys.flatMap((key,i)=>!key || yes(key)?[i]:[])};
  });
  const live=check(masks.map(x=>conditionTerm(h,x.condition,plan.strings)));
  return masks.filter((_,i)=>live[i]);
}
