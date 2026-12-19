// Pick a shortest labelled path to each vertex. A model path only
// proposes a sequence of decisions. The runner can reject it.
import { requireThat } from "../model/load.mjs";
import { committed } from "./questions.mjs";
import { describeState } from "./schedule.mjs";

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

export function decisions(g,path,posted=[]) {
  const result = [], live = g.operations.map(()=>null), arrivals = [];
  let sent = 0;
  for (const {action,to,from} of path) {
    if (action.startsWith("Defer(")) {
      const n = g.states[to].inbox.at(-1);
      const item = {at:result.length,kind:g.kinds[n-1]};
      arrivals.push(item);
      posted.push(item);
    }
    if (!/^(Init|Alarm|Caller|Answer|Replay|Settle\(\d+\))$/.test(action)) continue;
    const [index,band] = g.states[to].last;
    const m = g.table.moves[index-1];
    let queuedAt;
    if (action === "Replay") {
      const i = arrivals.findIndex(a=>a.kind === m.event);
      requireThat(i >= 0,"Replay before deferral");
      const [item] = arrivals.splice(i,1);
      queuedAt = item.at;
      item.handled = result.length;
    }
    const timer = g.table.shape.timers.find(t=>t.state === m.origin);
    const issued = m.marks.flatMap(k=>k.startsWith("send/") ? [k.split("/").at(-1)] : []);
    const op = m.event?.endsWith("::UncertainCrash") && m.event.split("::")[0];
    const slot = /^Settle\((\d+)\)$/.exec(action)?.[1];
    const adapter = op && describeState(g,from).calls[g.labels[Number(slot)-1]] === "handed";
    // A slot can be reused many times. Associate each settlement with
    // the index of the command that occupied it on this particular path.
    let retired;
    if (slot) {
      retired = live[Number(slot)-1];
      requireThat(Number.isInteger(retired),"Settlement without a live issue");
      live[Number(slot)-1] = null;
    }
    if (m.entered) live.fill(null);
    for (const kind of issued) {
      const i = g.operations.findIndex((name,i)=>name === kind && live[i] === null);
      requireThat(i >= 0,"Issuance beyond the certified capacity");
      live[i] = sent++;
    }
    requireThat(g.states[to].work.every((w,i)=>Boolean(w) === (live[i] !== null)),
      "Mismatched command retirement");
    result.push({row:index,edge:m.edge,from:m.origin,event:m.event,to:m.destination,entered:m.entered,
      ...(queuedAt !== undefined && {queuedAt}),...(slot && {retired}),...(adapter && {adapter:true}),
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
    if (d.retired !== undefined && (!input.event?.attemptId || d.retired >= sent ||
      input.event.attemptId !== run.commands[d.retired]?.attemptId)) return false;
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

// Expand a finite number of turns of the lasso, including the edge back
// to its first vertex. Never infer an unbounded run from this expansion.
export function turns(g,result,count) {
  const {trace,loop} = result;
  requireThat(Number.isSafeInteger(count) && count > 0 && count <= 24,"Invalid repetition count");
  requireThat(trace && trace.length * count <= 8192,"Model prefix budget exceeded");
  const path = [{action:"Init",to:trace[0].vertex}];
  function append(i) {
    const {vertex:from,next:action} = trace[i];
    const to = trace[i+1]?.vertex ?? trace[loop].vertex;
    requireThat(path.at(-1).to === from && g.edges[from]?.some(e=>e.to === to && e.action === action),
      "Unmatched model step");
    path.push({action,from,to});
  }
  for (let i=0;i<loop;i++) append(i);
  const prefix = decisions(g,path).length;
  for (let n=0;n<count;n++) for (let i=loop;i<trace.length;i++) append(i);
  const posted = [], guide = decisions(g,path,posted);
  return {guide,posted,prefix,period:(guide.length-prefix)/count};
}
