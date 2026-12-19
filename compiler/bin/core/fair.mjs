// Check the liveness result independently on the reachable graph.
// For weak fairness, every continuously enabled action must occur. A
// strongly connected region can visit all of its nodes and edges forever.
import { requireThat } from "../model/load.mjs";
import { components,reverse } from "./digraph.mjs";

const fair = (action,p)=>action === "Answer" ? !!p.assumeAnswer :
  !action.startsWith("Defer(") && !["Next","Crash","Caller","Regress","Replay","Ignore"].includes(action);
function enabled(g,i,p) {
  return new Set(g.edges[i].flatMap(e=>e.to !== i && fair(e.action,p) ? [e.action] : []));
}

function required(g,nodes,p) {
  let all;
  for (const i of nodes) {
    const acts = enabled(g,i,p);
    all = all === undefined ? acts : all.intersection(acts);
  }
  return all;
}

function mayContinue(g,back,allowed,p) {
  const reach = new Set();
  // The prefix may crash. A fair counterexample must eventually remain online.
  for (const region of components(g.edges,back,i=>allowed(i) && g.states[i].online)) {
    // Explicit stuttering provides a loop even for a singleton.
    // A successful group must finish. Stuttering forever between
    // decisions of one uncommitted transaction is not a history.
    if (![...region].some(i=>!g.states[i].provisional)) continue;
    const must = required(g,region,p);
    for (const i of region) for (const {to,action} of g.edges[i])
      if (to !== i && region.has(to)) must.delete(action);
    if (!must.size) for (const i of region) reach.add(i);
  }
  for (const i of reach) for (const j of back[i]) if (allowed(j)) reach.add(j);
  return reach;
}

function tests(g,property) {
  const c = i=>g.cells[g.states[i].pc];
  if (property.id === "drain") {
    const pending = i=>g.table.shape.worker ? c(i).tickets > 0 : c(i).waiting;
    return {trigger:pending,goal:i=>!pending(i)};
  }
  if (property.id === "termination") return {trigger:i=>g.starts.has(i),goal:i=>c(i).terminal};
  const seen = i=>!property.committed || !g.states[i].provisional;
  return {trigger:i=>seen(i) && c(i).triggers.includes(property.id),goal:i=>seen(i) && c(i).responses.includes(property.id)};
}

export function response(g,property) {
  const back = reverse(g.edges);
  const fair = mayContinue(g,back,()=>true,property);
  requireThat([...g.starts].some(i=>fair.has(i)),"No fair continuation");
  const {trigger,goal} = tests(g,property);
  const starts = [...fair].filter(trigger);
  const bad = mayContinue(g,back,i=>!goal(i),property);
  return {fairStates:fair.size,triggerStates:starts.length,pendingStates:starts.filter(i=>!goal(i)).length,
    counterexample:starts.some(i=>bad.has(i))};
}

// Check a specific lasso as well as the existence of a bad component.
// TLC's final edge may be a stutter, including when the last state has
// additional successors. Every action must have the stated endpoints.
export function validateCycle(g,property,ids,loop,actions) {
  requireThat(g.starts.has(ids[0]) && loop >= 0 && loop < ids.length && ids.length === actions.length,
    "Bad counterexample boundary");
  const suffix = ids.slice(loop);
  requireThat(suffix.every(i=>g.states[i].online),"Cycle violates stable-host premise");
  requireThat(suffix.some(i=>!g.states[i].provisional),"Cycle never commits");
  const must = required(g,suffix,property);
  for (const [j,i] of ids.entries()) {
    const to = ids[j+1] ?? ids[loop];
    const action = actions[j];
    requireThat(g.edges[i].some(e=>e.to === to && e.action === action),"Invalid counterexample edge "+action);
    if (j >= loop && to !== i) must.delete(action);
  }
  requireThat(!must.size,"Unfair counterexample");
  const {trigger,goal} = tests(g,property);
  const lastGoal = ids.findLastIndex(goal);
  requireThat(lastGoal < loop && ids.some((i,j)=>j > lastGoal && trigger(i)),
    "No unanswered trigger on counterexample");
}
