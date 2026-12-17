// At a committed, live boundary the inbox contains only inputs deferred
// by the current state. Init starts empty. A deferral adds one such input.
// A stay keeps the state. Every entry (even into the same state) scans the
// inbox again after each nested entry. The last pass can retain only the
// inputs still deferred there. Terminal entry stops replay and the instance
// cannot accept another matching reply. Migration checks each queued
// kind against the live target's deferrals. No FIFO bound is needed.
import { requireThat, same } from "./load.mjs";

export function replyBoundary(plan,p,state,hs) {
  const {machine:m}=p, states=m.source.states;
  const live=Object.keys(states);
  if (live.every(tag=>!states[tag].defer.length)) return;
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
      typeof r.entered==="boolean" && (r.entered || r.to===h.from))) &&
    hs.every(h=>same(h,plan.handlers.find(row=>row.from===state && row.event===h.event))),
    "Incomplete deferred input or transition inventory");

  // Overapproximate all prefixes, including decisions executed by replay.
  // A stay or terminal entry has no scan. On any other entry an explicit
  // handler for a possible queued kind could change the immediate answer.
  const byState=Map.groupBy(plan.handlers,h=>h.from);
  const reached=new Set([null]);
  for (const from of reached) for (const h of byState.get(from)??[])
    for (const r of h.routes) reached.add(r.to);
  requireThat(reached.has(state),"No path to the reply state");
  const queued=states[state].defer;
  for (const h of hs) for (const r of h.routes) {
    if (!r.entered || m.terminalTags.has(r.to)) continue;
    for (const event of queued) requireThat(!Object.hasOwn(states[r.to].on,event),
      "A deferred "+event+" could run after "+h.event+" enters "+r.to);
  }
  return {buffering:live.filter(tag=>reached.has(tag) && states[tag].defer.length),possible:[...queued]};
}
