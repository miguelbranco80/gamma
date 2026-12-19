// Pick a shortest labelled path to each vertex. A model path only
// proposes a sequence of decisions. The runner can reject it.
import { requireThat } from "../model/load.mjs";
import { committed } from "./questions.mjs";

export function routes(g) {
  const parent = new Map(), queue = [...g.starts];
  for (const to of queue) parent.set(to,{to,action:"Init"});
  for (const from of queue) for (const e of g.edges[from]) if (!parent.has(e.to)) {
    parent.set(e.to,{from,...e});
    queue.push(e.to);
  }
  function path(to) {
    const result = [];
    while (to !== undefined) {
      const row = parent.get(to);
      requireThat(row,"Missing model predecessor");
      result.push(row);
      to = row.from;
    }
    return result.reverse();
  }
  return {queue,path};
}

export function decisions(g,path) {
  const result = [];
  for (const {action,to} of path) {
    if (!/^(Init|Alarm|Caller|Settle\(\d+\))$/.test(action)) continue;
    const [index,band] = g.states[to].last;
    const m = g.table.moves[index-1];
    const timer = g.table.shape.timers.find(t=>t.state === m.origin);
    const issued = m.marks.flatMap(k=>k.startsWith("send/") ? [k.split("/").at(-1)] : []);
    result.push({edge:m.edge,from:m.origin,event:m.event,to:m.destination,entered:m.entered,
      issued,...(timer && g.cells[m.from].armed && {timer,band})});
  }
  return result;
}

export function target(model,guide) {
  const step = model.steps.find(s=>s.id === guide.at(-1).edge);
  requireThat(step,"Missing source decision");
  return {id:"prefix",quantifier:"some",cases:[committed(step,"true")]};
}

// Multiple source branches can have identical visible effects. Compare
// every recorded input, destination, issue and sampled timer relation.
// This does not identify the internal branch or scheduler microsteps.
export function agrees(guide,run) {
  if (run.result !== "committed" || run.history.length !== guide.length || !run.reopened) return false;
  let entered, sent = 0;
  for (const [i,d] of guide.entries()) {
    const {input,state,issued} = run.history[i];
    if ((input.event?.kind ?? null) !== d.event || state !== d.to || issued !== d.issued.length) return false;
    for (const kind of d.issued) if (run.commands[sent++]?.kind !== kind) return false;
    if (d.timer) {
      const due = entered + d.timer.delayMs;
      const at = input.atMs;
      if ((at < due ? 0 : at === due ? 1 : 2) !== d.band) return false;
      if (d.offset !== undefined && at-due !== d.offset) return false;
    }
    if (d.entered) entered = input.atMs;
  }
  return sent === run.commands.length;
}
