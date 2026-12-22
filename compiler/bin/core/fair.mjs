// Independent liveness check on the reachable graph. A run can visit
// every node and every internal edge of a finite strongly connected
// region infinitely often. Test whether such a run can meet the premises.
import { requireThat } from "../model/load.mjs";
import { components,reverse } from "./digraph.mjs";

const fair = (action,p)=>action === "Answer" ? !!p.assumeAnswer :
  !action.startsWith("Defer(") && !["Next","Crash","Caller","Regress","Replay","Ignore"].includes(action);

function obligations(g,p) {
  const weak = g.weak ?? fair;
  const enabled = g.edges.map((out,i)=>new Set(out.flatMap(e=>
    e.to !== i && weak(e.action,p) ? [e.action] : [])));
  // A reply can be temporarily unavailable during handoff even though
  // the same handler stays eligible at every committed cut. These weak
  // obligations are discharged by the actual published event, not by a
  // different result on its operation or by the same tag in another state.
  const replies = (p.assumeReplies ?? []).map(({state,event,operation})=>{
    const key = Symbol(event);
    const {shape,moves} = g.table;
    const sources = new Set(moves.filter(m=>m.origin === state && m.event === event &&
      !m.marks.some(mark=>mark.startsWith("bad/") && shape.vetoes.includes(mark.slice(4)))).map(m=>m.from));
    for (const [i,s] of g.states.entries()) {
      if (s.provisional || sources.has(s.pc) && g.cells[s.pc].calls.includes(operation)) enabled[i].add(key);
    }
    return {key,taken(edge) {
      const row = moves[g.states[edge.to].last[0]-1];
      return edge.action.startsWith("Settle(") && row?.origin === state && row.event === event;
    }};
  });
  const strong = (g.strong?.(p) ?? []).map(test=>({
    test,enabled:g.edges.map((out,i)=>out.some(e=>e.to !== i && test(i,e)))
  }));
  return {enabled,strong,replies};
}

function required(nodes,{enabled}) {
  let all;
  for (const i of nodes)
    all = all === undefined ? new Set(enabled[i]) : all.intersection(enabled[i]);
  return all;
}

function mayContinue(g,back,allowed,rules) {
  const reach = new Set();
  // The prefix may crash. A fair suffix must eventually remain online.
  const pending = [...components(g.edges,back,i=>allowed(i) && g.states[i].online)];
  for (const region of pending) {
    // Explicit stuttering provides a loop even for a singleton.
    // A successful group must finish. Stuttering forever between
    // decisions of one uncommitted transaction is not a history.
    if (![...region].some(i=>!g.states[i].provisional)) continue;
    const must = required(region,rules), missing = new Set(rules.strong);
    for (const i of region) for (const e of g.edges[i]) if (e.to !== i && region.has(e.to)) {
      must.delete(e.action);
      for (const r of rules.replies) if (r.taken(e)) must.delete(r.key);
      for (const rule of missing) if (rule.test(i,e)) missing.delete(rule);
    }
    // A continuously enabled weak obligation with no internal action
    // also blocks every subregion. For strong fairness we can instead
    // stop visiting all enabling nodes. Check the remaining SCCs again.
    if (must.size) continue;
    const keep = i=>{
      for (const rule of missing) if (rule.enabled[i]) return false;
      return true;
    };
    if (missing.size && [...region].some(i=>!keep(i))) {
      for (const part of components(g.edges,back,keep,region)) pending.push(part);
    } else for (const i of region) reach.add(i);
  }
  for (const i of reach) for (const j of back[i]) if (allowed(j)) reach.add(j);
  return reach;
}

function tests(g,property) {
  if (g.responses) return g.responses(property);
  const c = i=>g.cells[g.states[i].pc];
  if (property.id === "drain") {
    const pending = i=>g.table.shape.worker ? c(i).tickets > 0 : c(i).waiting;
    return [{trigger:pending,goal:i=>!pending(i)}];
  }
  if (property.id === "termination") return [{trigger:i=>g.starts.has(i),goal:i=>c(i).terminal}];
  const seen = i=>!property.committed || !g.states[i].provisional;
  return [{trigger:i=>seen(i) && c(i).triggers.includes(property.id),goal:i=>seen(i) && c(i).responses.includes(property.id)}];
}

export function response(g,property) {
  const back = reverse(g.edges);
  const rules = obligations(g,property);
  const fair = mayContinue(g,back,()=>true,rules);
  requireThat([...g.starts].some(i=>fair.has(i)),"No fair continuation");
  const active = new Set(), pending = new Set();
  let counterexample = false;
  for (const {trigger,goal} of tests(g,property)) {
    const bad = mayContinue(g,back,i=>!goal(i),rules);
    for (const i of fair) if (trigger(i)) {
      active.add(i);
      if (!goal(i)) pending.add(i);
      if (bad.has(i)) counterexample = true;
    }
  }
  return {fairStates:fair.size,triggerStates:active.size,pendingStates:pending.size,counterexample};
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
  const rules = obligations(g,property);
  const must = required(suffix,rules);
  const strong = new Set(rules.strong.filter(r=>suffix.some(i=>r.enabled[i])));
  for (const [j,i] of ids.entries()) {
    const to = ids[j+1] ?? ids[loop];
    const action = actions[j];
    const edge = g.edges[i].find(e=>e.to === to && e.action === action);
    requireThat(edge,"Invalid counterexample edge "+action);
    if (j >= loop && to !== i) {
      must.delete(action);
      for (const r of rules.replies) if (r.taken(edge)) must.delete(r.key);
      for (const rule of strong) if (rule.test(i,edge)) strong.delete(rule);
    }
  }
  requireThat(!must.size && !strong.size,"Unfair counterexample");
  requireThat(tests(g,property).some(({trigger,goal})=>{
    const lastGoal = ids.findLastIndex(goal);
    return lastGoal < loop && ids.some((i,j)=>j > lastGoal && trigger(i));
  }),"No unanswered trigger on counterexample");
}
