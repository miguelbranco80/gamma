// Summarize committed caller inputs from the complete decision inventory.
// Keep both sides of every branch, including unsatisfiable conditions.
// In particular, arriving in a final state cannot undo an earlier write.
import { requireThat, same } from "./load.mjs";

const names = xs => [...xs].sort();
const writes = route => route.sends.some(s=>s.kind==="write");

// The caller list comes from the executable protocol. The reactions and
// all their exits come from the checked induction plan. Absence of a
// reaction only means ignore after ruling out deferral and checking both
// inventories, including handlers that never issue any commands.
function inventory(plan,p) {
  const m=p.machine, states=m.source.states, callers=plan.callers;
  requireThat(plan.digest && p.info.digest===plan.digest && !plan.gaps.length,
    "Different executable or incomplete decision inventory");
  requireThat(!m.local && !m.keyedReplies?.size &&
    Object.values(p.layout.operations).every(o=>["write","read"].includes(o.mode)) &&
    Object.values(states).every(s=>!s.defer.length),
    "Local peer, keyed reply, emission or deferred replay");
  const live=plan.states.filter(s=>!s.terminal).map(s=>s.tag);
  const finals=plan.states.filter(s=>s.terminal).map(s=>s.tag);
  requireThat(same(names(callers),names(m.inputs.events)) && same(names(callers),Object.keys(p.layout.events).sort()) &&
    same(names(live),Object.keys(states).sort()) && same(names(finals),names(m.terminalTags)) &&
    same(names([...live,...finals]),Object.keys(p.layout.states[m.version]).sort()),
    "Incomplete state or caller list");
  requireThat(plan.states.length<=96 && live.length*callers.length<=256 &&
    plan.handlers.reduce((n,h)=>n+h.routes.length,0)<=1024,"Caller table too large");
  const expected=new Map([[null,new Map([[null,m.source.init]])]]);
  for (const tag of live) expected.set(tag,new Map(Object.entries(states[tag].on)));
  const byState=new Map(live.map(tag=>[tag,new Map()]));
  const edges=[];
  for (const h of plan.handlers) {
    const todo=expected.get(h.from);
    requireThat(todo?.has(h.event) && todo.get(h.event)===h.line && h.routes.length,
      "Missing or repeated reaction");
    todo.delete(h.event);
    if (h.from!==null) byState.get(h.from).set(h.event,h);
    for (const r of h.routes) {
      requireThat((r.entered || r.to===h.from) && (byState.has(r.to) || m.terminalTags.has(r.to)) &&
        !r.localReplies.length && r.sends.every(s=>p.layout.operations[s.operation]?.mode===s.kind),
        "Incomplete destination or operation");
      edges.push({from:h.from,to:r.to,write:writes(r)});
    }
  }
  requireThat([...expected.values()].every(m=>!m.size),"Missing reaction");
  return {live,finals,callers,byState,edges};
}

// Propagate possible writes forwards and backwards. The complement is
// inductive. No clean state has an incoming write or a dirty predecessor.
// The reverse argument excludes future writes, including via timers, replies
// and arbitrarily many trips round a loop. Ignored inputs add no effects.
function cleanStates(tags,edges,from,to) {
  const dirty=new Set(edges.filter(e=>e.write).map(e=>e[to]));
  for (let n=-1;n!==dirty.size;) {
    n=dirty.size;
    for (const e of edges) if (dirty.has(e[from])) dirty.add(e[to]);
  }
  const clean=tags.filter(tag=>!dirty.has(tag));
  requireThat(edges.every(e=>!clean.includes(e[to]) ||
    (!e.write && (e[from]===null || clean.includes(e[from])))),"Incomplete write closure");
  return clean;
}

function action(h,m) {
  if (!h) return {kind:"ignore"};
  const {routes,line}=h, to=routes[0].to;
  if (routes.every(r=>r.entered && r.to===to)) {
    if (m.terminalTags.has(to) && routes.every(r=>!r.sends.length)) return {kind:"stop",line,to};
    const {operation,kind}=routes[0].sends[0]??{};
    if (["read","write"].includes(kind) && routes.every(r=>r.sends.length===1 &&
        r.sends[0].kind===kind && r.sends[0].when==="true" && r.sends[0].operation===operation))
      return {kind:kind==="read"?"read":"queue",line,to,operation};
  }
  // A handled stay is observably different from an ignored input for
  // progress. A conditional queue must never be described as mandatory.
  return {kind:"handler",line};
}

export function callerTable(plan,p) {
  const {live,finals,callers,byState,edges}=inventory(plan,p);
  const tags=[...live,...finals];
  const before=cleanStates(tags,edges,"from","to");
  const after=cleanStates(tags,edges,"to","from");
  const rows=live.flatMap(state=>callers.map(event=>({
    state,event,...action(byState.get(state).get(event),p.machine)
  })));
  const stops=new Set(rows.filter(r=>r.kind==="stop").map(r=>r.to));
  const displays=plan.viewConstants.filter(v=>stops.has(v.state));
  return {live,finals,callers,rows,displays,noPriorWrites:before,noFutureWrites:after};
}
