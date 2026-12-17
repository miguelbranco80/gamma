// At a committed, live boundary the inbox contains only inputs deferred
// by the current state. Init starts empty. A deferral adds one such input.
// A stay keeps the state. Every entry (even into the same state) scans the
// inbox again after each nested entry. The last pass can retain only the
// inputs still deferred there. Terminal entry stops replay and the instance
// cannot accept another matching reply. Migration checks each queued
// kind against the live target's deferrals. No FIFO bound is needed.
import { requireThat, same } from "./load.mjs";
import { checkedExits } from "./decision-coverage.mjs";

// Include every source exit, even impossible guards and replies with
// no matching request. Only absence from this set excludes a fresh path.
export function freshReplyStates(plan,p) {
  const {machine:m}=p, states=m.source.states;
  const live=Object.keys(states);
  const tags=new Set(plan.states.map(s=>s.tag));
  const events=new Set([...m.inputs.events,...m.inputs.timers]);
  const timers=new Map(plan.timers.map(t=>[t.state,t.event]));
  const inventory=[];
  for (const tag of live) {
    const source=states[tag];
    requireThat(source.defer.every(k=>events.has(k) && !Object.hasOwn(source.on,k)),
      "Unknown or handled deferred input in "+tag);
    for (const [event,line] of Object.entries(source.on)) inventory.push([tag,event,line]);
  }
  // inductionPlan already checked the lowered exit inventory. Also check
  // it against the generated dispatch, including the arms outside this row.
  const sorted=xs=>xs.map(x=>JSON.stringify(x)).sort();
  requireThat(plan.digest && p.info.digest===plan.digest && tags.size===plan.states.length &&
    same(new Set(plan.callers),m.inputs.events) && same(new Set(timers.values()),m.inputs.timers) &&
    timers.size===plan.timers.length && live.every(tag=>states[tag].timer===timers.get(tag)) &&
    tags.size===live.length+m.terminalTags.size &&
    plan.states.every(s=>s.terminal===m.terminalTags.has(s.tag) && s.terminal!==Object.hasOwn(states,s.tag)) &&
    same(sorted([[null,null,m.source.init],...inventory]),sorted(plan.handlers.map(h=>[h.from,h.event,h.line]))) &&
    plan.handlers.every(h=>h.routes.length && h.routes.every(r=>tags.has(r.to) &&
      typeof r.entered==="boolean" && (r.entered || r.to===h.from))),
    "Incomplete deferred input or transition inventory");
  const byState=Map.groupBy(checkedExits(plan),r=>r.from);
  const reached=new Set([null]);
  for (const from of reached) for (const r of byState.get(from)??[]) reached.add(r.to);
  return reached;
}

function inventory(plan,p,state,hs) {
  const states=p.machine.source.states, live=Object.keys(states);
  if (live.every(tag=>!states[tag].defer.length)) return;
  const reached=freshReplyStates(plan,p);
  requireThat(hs.every(h=>same(h,plan.handlers.find(row=>row.from===state && row.event===h.event))),
    "Incomplete deferred input or transition inventory");
  requireThat(reached.has(state),"No path to the reply state");
  return {buffering:live.filter(tag=>reached.has(tag) && states[tag].defer.length),
    possible:[...states[state].defer]};
}

export class DeferredCommit extends Error {}

export function replyBoundary(plan,p,state,hs) {
  const fifo=inventory(plan,p,state,hs);
  if (!fifo) return;
  const {machine:m}=p, states=m.source.states;
  for (const h of hs) for (const r of h.routes) {
    if (!r.entered || m.terminalTags.has(r.to)) continue;
    for (const event of fifo.possible) if (Object.hasOwn(states[r.to].on,event))
      throw new DeferredCommit("A deferred "+event+" could run after "+h.event+" enters "+r.to);
  }
  return fifo;
}

// Public answers can survive a change of state. During replay no new
// input kind arrives. Close each possible destination under all originally
// deferred kinds, allowing every order and any number of occurrences.
// A stay never changes the tag. Include the starting state even when
// termination there is impossible. This only adds proof obligations.
export function replayClosure(plan,p,state,hs) {
  const fifo=inventory(plan,p,state,hs);
  requireThat(fifo?.possible.length && !p.machine.local,"Need a standalone deferred boundary");
  const exits=hs.flatMap(h=>h.routes);
  const entries=new Set(exits.filter(r=>r.entered).map(r=>r.to));
  const edges=Map.groupBy(plan.handlers.filter(h=>fifo.possible.includes(h.event)),h=>h.from);
  const closure=Array.from(new Set(exits.map(r=>r.to)),from=>{
    const possible=new Set([from]);
    if (entries.has(from)) for (const next of possible)
      for (const h of edges.get(next)??[]) for (const r of h.routes) possible.add(r.to);
    return {from,states:[...possible]};
  });
  return {...fifo,closure};
}
