// Compare a terminal decision with a second evaluation of the same
// handler. Different branches writing the same result count as equal.
// Only the first copy must finish. The second can take any exit.
import {checkEffects} from "./decision-coverage.mjs";
import {layoutCheck} from "./event-options.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {once,query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";
import {priorTerm as other} from "./source-product.mjs";

export const limits={fields:20,steps:8,bytes:4<<20};
const no=x=>"(not "+x+")";

function inventory(plan,{layout,machine,info},h) {
  checkEffects(plan);
  requireThat(plan.handlers.includes(h) && plan.digest===info.digest && !plan.gaps.length &&
    !plan.joins.length && !machine.local && !machine.protocol.guarded &&
    !plan.timers.length && plan.callers.includes(h.event) && h.from &&
    !Object.keys(h.slots).length && h.sites.every(s=>s.safe && s.when && !s.text),
    "Expected a checked scalar caller decision");
  const states=layout.states[machine.version];
  layoutCheck(layout,h,{start:["record",layout.context],saved:states[h.from],
    input:layout.events[h.event],now:"Instant"},true);
  const vars=Object.values(h.vars);
  requireThat(vars.length<=limits.fields+1 && h.vars.now && vars.every(x=>/^x\d+$/.test(x)) &&
    new Set(vars).size===vars.length && same(Object.keys(h.shape).sort(),Object.keys(h.vars).sort()),
    "Incomplete decision inputs");
  for (const r of h.routes) {
    const dest=plan.states.find(x=>x.tag===r.to);
    requireThat(dest && !Object.keys(dest.slots).length && !r.sends.length && !r.localReplies.length &&
      dest.terminal===machine.terminalTags.has(r.to) && (!dest.terminal || r.entered) &&
      Object.keys(dest.shape).every(k=>r.updates[k]),"Incomplete decision result");
    layoutCheck(layout,dest,{saved:states[r.to]},true);
  }
  return h.routes.filter(r=>machine.terminalTags.has(r.to));
}

export function proveInputEffects(plan,p,h) {
  const exits=inventory(plan,p,h);
  const domain=and([h.domain,h.valid]);
  const live=or(exits.map(r=>r.when));
  const differs=or(exits.flatMap(a=>h.routes.map(b=>{
    const fields=Object.keys(plan.states.find(s=>s.tag===a.to).shape);
    const different=a.to!==b.to ? "true" : or(fields.map(k=>wrong(a.updates[k],other(b.updates[k]))));
    return and([a.when,other(b.when),different]);
  })));
  // Check safety separately. Assuming successful evaluation here would
  // hide inputs that can invalidate a destination or overflow a let.
  const unsafe=or([no(once(h.routes.map(r=>r.when))),...h.sites.map(s=>and([s.when,no(s.safe)]))]);
  const vars=Object.entries(h.vars);
  const fields=vars.filter(([k])=>k!=="now").map(([field])=>{
    const alone=and([live,...vars.map(([k,x])=>k===field?wrong(x,other(x)):"(= "+x+" "+other(x)+")")]);
    return {field,alone,change:and([alone,differs])};
  });
  const script="; "+plan.digest+" · "+h.from+" on "+h.event+" L"+h.line+"\n"+
    plan.smt+other(plan.smt)+"(assert "+and([domain,other(domain)])+")\n"+
    "; Any uncovered input, overlap or evaluation failure? Can the terminal result vary?\n"+
    query(unsafe)+query(differs)+
    fields.map(({field,alone,change})=>"; Vary only "+field+". Possible? Can it change the result?\n"+
      query(alone)+query(change)).join("");
  const expected=solve(script,limits).split("\n");
  requireThat(expected.length===2+2*fields.length && expected.every(s=>s==="sat" || s==="unsat"),
    "Inconclusive input comparison");
  if (expected[0]!=="unsat" || expected[1]!=="sat") return;
  const targets=[];
  for (const [i,{field,alone,change}] of fields.entries()) {
    // A singleton or a component tied to another field by a refinement
    // cannot be varied independently, so draw no conclusion about it.
    if (expected[2*i+2]!=="sat") continue;
    const changed=expected[2*i+3]==="sat";
    targets.push({field,changed,goal:changed?change:alone});
  }
  return {script,proof:{digest:hash(script),expected},targets};
}
