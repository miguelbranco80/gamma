import {callerTable} from "./caller-actions.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {requireThat,same} from "./load.mjs";

const sorted=xs=>[...xs].sort();

// Emissions are missing from the durable-send inventory. Allow them
// only when every declared notification has an unguarded product of
// plain String and Bool fields. The compiler checks the argument types,
// and the ordinary evaluation sites include Step::Emit arguments. Their
// callbacks run after commit. Do not infer an emission count or delivery.
export function strategyInventory(plan,p) {
  const {boundary}=eventBoundary(p);
  if (!boundary?.emits) return callerTable(plan,p);
  const {layout,machine:m}=p, states=m.source.states;
  const notifications=[];
  for (const [operation,op] of Object.entries(layout.operations)) {
    if (["read","write"].includes(op.mode)) continue;
    requireThat(op.mode==="emit" && op.payload[0]==="record" &&
      Object.values(op.payload[1]).every(t=>t==="String" || t==="Bool") &&
      !layout.rules?.some(r=>r.operation===operation),"Guarded, refined or complex notification");
    notifications.push({operation,fields:op.payload[1]});
  }
  // Check the original, complete protocol including the notifications.
  const {callers}=plan, finals=sorted(m.terminalTags), live=Object.keys(states);
  requireThat(plan.digest && p.info.digest===plan.digest && !plan.gaps.length &&
    !m.local && !m.keyedReplies?.size && !boundary.deferred.length &&
    plan.states.length<=96 && live.length*callers.length<=256 &&
    same(sorted(callers),sorted(m.inputs.events)) && same(sorted(callers),sorted(Object.keys(layout.events))) &&
    same(sorted(plan.states.filter(s=>s.terminal).map(s=>s.tag)),finals) &&
    same(sorted(plan.states.filter(s=>!s.terminal).map(s=>s.tag)),sorted(live)) &&
    same(sorted([...live,...finals]),sorted(Object.keys(layout.states[m.version]))),"Incomplete notification inventory");
  const source=[[null,null,m.source.init],...live.flatMap(tag=>
    Object.entries(states[tag].on).map(([event,line])=>[tag,event,line]))];
  requireThat(same(sorted(source.map(x=>JSON.stringify(x))),
    sorted(plan.handlers.map(h=>JSON.stringify([h.from,h.event,h.line])))) &&
    plan.handlers.every(h=>h.routes.length && h.routes.every(r=>
      (r.entered || h.from===r.to) && (live.includes(r.to) || finals.includes(r.to)) &&
      !r.localReplies.length && r.sends.every(s=>["read","write"].includes(s.kind) &&
        layout.operations[s.operation]?.mode===s.kind))),"Different notification program decisions");
  return {callers,finals,notifications};
}

// A loop in our chosen calls alone says nothing about a different
// caller's escape. Retain only a set closed under *every* source exit,
// even infeasible branches. Ignored calls and refusals preserve the wait.
export function closedMoves(plan,rows) {
  const tags=new Set(rows.filter(r=>r.rule.effect.kind==="move").map(r=>r.rule.state));
  const inventory=[...tags].flatMap(state=>plan.callers.map(event=>{
    const h=plan.handlers.find(a=>a.from===state && a.event===event);
    const exits=h?.routes.map(r=>({to:r.to,line:r.line,work:!!r.sends.length ||
      r.entered && plan.entryTimers.some(t=>t.state===r.to)}))??[];
    return {state,event,exits};
  }));
  for (let n=-1;n!==tags.size;) {
    n=tags.size;
    for (const {state,exits} of inventory)
      if (exits.some(e=>e.work || !tags.has(e.to))) tags.delete(state);
  }
  if (!tags.size) return;
  const reactions=inventory.filter(r=>tags.has(r.state));
  requireThat(reactions.every(r=>r.exits.every(e=>!e.work && tags.has(e.to))),"Open caller group");
  return {tags:[...tags],reactions};
}
