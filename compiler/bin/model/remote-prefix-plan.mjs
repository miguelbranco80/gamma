// Before the first entry one caller can replace values, and another
// can select an order. After entry the existing FIFO proof permits only
// deferral and ignoring. Name the values carried across that boundary.
import {eventRule} from "./event-rules.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {exits,issued} from "./remote-commit-proof.mjs";
import {payload} from "./reply-result.mjs";

const saved=f=>/^saved(?:\.|$)/.test(f);
const simple=x=>x && Object.keys(x).length===1 && (Object.hasOwn(x,"literal") ||
  /^(input|start|saved)(\.|$)/.test(x.key));
const inverse={"==":"!=","!=":"==",">":"<=",">=":"<","<":">=","<=":">"};

// A name for every scalar, including leaves of nested records. Do not
// report a complete order if both projections dropped the same field.
function inventory(layout,type,role,shape) {
  const fields=Object.keys(shape).filter(k=>k===role || k.startsWith(role+"."));
  const wire=new Map([...payload(layout,type)].map(([k,t])=>[role+k,t]));
  for (const f of fields) {
    const path=f.split(".").map(wireKey).join(".");
    requireThat(wire.get(path)===shape[f] && wire.delete(path),"Different FIFO field "+f);
  }
  requireThat(!wire.size && fields.length<=16,"Incomplete FIFO record");
}

function assignments(c) {
  requireThat(!c.unknown.length && !c.requests && !c.selection && !c.calculation &&
    c.values.every(v=>simple(v.value)),"Need direct FIFO assignments");
  return c.values;
}

// Make the selected branch positive, irrespective of its source order.
function tests(c) {
  if (!c.condition) return [];
  const {all,otherwise}=c.condition;
  let parts=all;
  if (!all && otherwise?.length===1 && otherwise[0].length===1) {
    const [test]=otherwise[0];
    parts=[{...test,op:inverse[test.op]}];
  }
  requireThat(parts?.length && parts.length<=4 && parts.every(t=>Object.hasOwn(inverse,t.op) &&
    [t.left,t.right].filter(x=>x!==undefined).every(x=>/^(input|start|saved)(\.|$)/.test(x))),
    "Need a simple test on the entering caller");
  return parts;
}

export function prefixPlan(plan,p,h,claim,graph) {
  const [c]=claim.cells,[g]=graph, {possible}=claim.fifo;
  if (graph.length!==1 || !g.scan || g.fold || possible.length>2 ||
      issued(c).length>1 || !c.entered || c.terminal || c.condition || c.index ||
      (g.passive || issued(c).length || c.arm) && exits(g).length ||
      h.routes.length!==1 || h.routes[0].when!=="true" || claim.boundary.emits ||
      exits(g).length>1 || g.routes.some(r=>r.arm || r.terminal ||
        r.requests.length!==Number(r.entered))) return;
  const {machine:m,layout}=p;
  if (c.arm) requireThat(m.source.states[c.to].timer===c.arm.event &&
    same(plan.entryTimers.find(t=>t.state===c.to),{state:c.to,...c.arm}),
    "Different alarm on a FIFO receiver");
  const handled=possible.filter(event=>!g.passive?.some(x=>x.caller===event));
  const args=handled.map(event=>plan.handlers.find(k=>k.from===c.to && k.event===event));
  const clean=k=>k?.valid && k.domain && !Object.keys(k.slots).length &&
    !k.ambient.bind && !k.ambient.clock && !k.ambient.cancel;
  if (!clean(h) || !args.length || !args.every(clean)) return;
  const before=plan.states.find(s=>s.tag===c.to);
  inventory(layout,layout.states[m.version][c.to],"saved",before.shape);
  const fields=assignments(c), base=fields.filter(v=>saved(v.field));
  // Freeze the request separately. A later caller can replace saved
  // values without changing a payload already copied to the outbox.
  const sent=fields.filter(v=>!saved(v.field));
  if (c.queue) {
    const [s]=h.routes[0].sends;
    requireThat(s && !s.safeUntil && s.when==="true" && ["read","write"].includes(s.kind),
      "Unsupported surviving FIFO request");
    inventory(layout,layout.operations[s.operation].payload,"sent",s.shape);
  }
  requireThat(base.length && base.length===Object.keys(before.shape).length,"Missing initial FIFO field");
  let update,select;
  for (const k of args) {
    inventory(layout,layout.events[k.event],"input",k.shape);
    requireThat(same(Object.keys(k.shape).filter(saved).sort(),Object.keys(before.shape).sort()) &&
      base.every(v=>k.shape[v.field]===v.type),"Different receiving state");
    const {claim:rule}=eventRule(plan,p,k);
    requireThat(!rule.excluded && !rule.boundary.emits && rule.cells.length===k.routes.length &&
      rule.cells.every((x,i)=>x.index===i),"Need all caller cases");
    const winner=rule.cells.find(x=>x.entered);
    if (winner) {
      const r=k.routes[winner.index], [s]=r.sends;
      requireThat(!select && rule.cells.length<=2 && !s.safeUntil && s.when==="true" &&
        ["read","write"].includes(s.kind),"Unsupported selected FIFO request");
      inventory(layout,layout.states[m.version][winner.to],"saved",plan.states.find(t=>t.tag===winner.to).shape);
      inventory(layout,layout.operations[s.operation].payload,"sent",s.shape);
      select={event:k.event,index:winner.index,to:winner.to,queue:winner.queue,
        tests:tests(winner),values:assignments(winner)};
    } else {
      requireThat(!update && k.routes.length===1 && k.routes[0].when==="true","Need one unconditional updater");
      const values=assignments(rule.cells[0]).filter(v=>v.value.key!==v.field);
      requireThat(values.every(v=>!v.value.key || !saved(v.value.key)),"An update depends on an earlier saved value");
      update={event:k.event,values};
    }
  }
  const source={smt:plan.smt,strings:plan.strings,reply:h,callers:args};
  return {base,...sent.length && {sent},...update && {update},...select && {select},source};
}
