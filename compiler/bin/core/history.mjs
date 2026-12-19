// Does the checked schedule contain this observed decision history?
// Existential matching of the whole prefix, never a fresh search from
// every individually plausible state. Unobserved actions stay implicit.
import { requireThat,same } from "../model/load.mjs";
import { observation } from "./replay.mjs";
import { checkWait,waitObservation } from "./local-history.mjs";
import { workByRevision } from "./outbox.mjs";
import { abandonedAt,pendingAt } from "./schedule.mjs";

const issued = m=>m.marks.flatMap(k=>k.startsWith("send/") ? [k.split("/").at(-1)] : []);
const sorted = values=>values.toSorted();
const active = cut=>cut.timers.find(t=>t.status === "Active");

export function committedHistory(run) {
  requireThat(run.reopened && run.checkpoints,"Need reopened runner checkpoints");
  const history = run.history.filter(h=>!h.rolledBack);
  const cuts = run.checkpoints;
  if (run.followUp) {
    const {inputs,trace,entered} = run.followUp;
    for (const [i,s] of trace.entries()) {
      const index = history.length;
      requireThat(s.phase === "Step" && !s.deferred && !s.ignored && inputs[i].event.kind === s.event,
        "Unsupported nested follow-up");
      const issued = cuts[index].commands.length-cuts[index-1].commands.length;
      history.push({input:{atMs:s.atMs,...inputs[i]},entered:entered[i],issued,state:s.state,automatic:true});
    }
  }
  requireThat(history.length === cuts.length,"Unaccounted committed decision");
  return history;
}

// Read the command log and public state at a single durable cut. A
// suspended task has an outstanding local ticket in addition to outbox
// work. A later rollback must not erase an earlier publication.
function publication(history,cut) {
  const local = cut.local?.filter(r=>!Object.hasOwn(r,"answer")).map(r=>r.operation) ?? [];
  return {result:"committed",history,state:cut.current.state,commands:cut.commands,
    pending:local.length ? [...cut.pending,...local] : cut.pending};
}

export function afterPump(run) {
  if (!run.followUp) return run;
  const {followUp,...base} = run;
  return {...base,...publication(committedHistory(run),run.checkpoints.at(-1))};
}

export function position(history,i) {
  const step = history[i];
  return {decision:i+1,from:history[i-1]?.state ?? null,event:step.input.event?.kind ?? "init",
    state:step.state,atMs:step.input.atMs,...(step.automatic && {automatic:true})};
}

export function firstPublication(p,q,run) {
  const history = committedHistory(run);
  for (const [i,cut] of run.checkpoints.entries()) {
    requireThat(cut.current.state.tag === history[i].state,"Different recorded checkpoint");
    const answer = observation(p,q,publication(history.slice(0,i+1),cut));
    if (answer.holds === (q.quantifier === "some"))
      return {stage:history[i+1]?.replay ? "decision inside commit" : "publication",...position(history,i),...answer};
  }
}

export function reading(unit,g,history,cut,previous) {
  const {input,issued:n,entered} = history.at(-1);
  const {commands,pending,current,tickets} = cut;
  const {state} = current;
  const local = waitObservation(cut,previous);
  const observed = publication(history,cut);
  const holds = term=>observation(unit.p,{term},observed).holds;
  const counts = {};
  for (const [op,max] of Object.entries(g.table.shape.counts))
    counts[op] = Math.min(commands.filter(c=>c.kind === op).length,max+1);
  const triggers = [],responses = [],marks = [];
  const added = commands.slice(commands.length-n);
  for (const q of unit.qs) {
    if (q.kind === "liveness" && g.table.shape.temporal.some(x=>x.id === q.id)) {
      if (holds(q.term[1])) triggers.push(q.id);
      if (holds(q.term[2])) responses.push(q.id);
    }
    if (q.unsupported || q.cases.some(c=>c.good === null)) continue;
    if (q.kind === "invariant") marks.push(["bad/"+q.id,!holds(q.term)]);
    if (q.kind === "witness") marks.push(["witness/"+q.id,holds(q.term)]);
    if (q.kind === "before" || q.kind === "window") {
      const first = commands.find(c=>c.kind === q.operation);
      const sent = added.some(c=>c.kind === q.operation);
      const bad = sent && (q.kind === "before" ? input.atMs >= first.safeUntilMs :
        added.includes(first) && first.safeUntilMs !== input.atMs+q.windowMs);
      marks.push(["bad/"+q.id,bad]);
    }
  }
  return {event:input.event?.kind ?? null,entered,added,marks,
    tag:state.tag,terminal:unit.p.machine.terminalTags.has(state.tag),armed:!!active(cut),
    tickets,calls:sorted(pending),counts,triggers,responses,...local};
}

export function difference(x,g,row) {
  const m = g.table.moves[row-1], c = g.cells[m.to];
  if (m.event !== x.event) return "event";
  if (x.entered !== undefined && m.entered !== x.entered) return "entry";
  if (c.tag !== x.tag || c.terminal !== x.terminal) return "state";
  if (c.armed !== x.armed) return "active timer";
  if (c.tickets !== x.tickets) return "outstanding tickets";
  if (c.waiting !== x.waiting) return "local wait";
  if (x.posted !== undefined && m.marks.filter(k=>k.startsWith("post/")).length !== x.posted)
    return "local ticket issuance";
  if (!same(x.calls,sorted(c.calls))) return "live requests";
  if (!same(x.counts,c.counts)) return "issue count";
  if (!same(x.added.map(c=>c.kind),issued(m))) return "command order";
  if (!same(x.triggers,c.triggers)) return "trigger";
  if (!same(x.responses,c.responses)) return "response";
  for (const [key,value] of x.marks) if (m.marks.includes(key) !== value) return key;
}

// Track actual attempt IDs through slot reuse. Several model vertices
// can fit the same observations. Keep all survivors until the next cut.
function assign(g,state,x,cut,prior,retired) {
  const ids = x.entered ? g.operations.map(()=>null) : prior.slice();
  if (retired >= 0 && !x.entered) ids[retired] = null;
  for (const cmd of x.added) {
    const slot = g.operations.findIndex((op,i)=>op === cmd.kind && ids[i] === null);
    if (slot === -1) return;
    ids[slot] = cmd.attemptId;
  }
  if (!same(sorted(ids.filter(id=>id !== null)),sorted(cut.pendingIds)) ||
    !state.work.every((w,i)=>Boolean(w) === (ids[i] !== null))) return;
  return ids;
}

// Match observed actions while allowing the finite clock to move.
// The product graph gives its clock actions participant-specific names.
export function *visible(g,starts,stats,decode=a=>a) {
  const queue = new Map(starts);
  for (const [from,path] of queue) {
    if (++stats.checked > 100000) { stats.open = true; return; }
    for (const edge of g.edges[from]) {
      const kind = decode(edge.action);
      if (kind === "Tick" || kind === "Regress") {
        if (!queue.has(edge.to)) queue.set(edge.to,path);
      } else yield {from,path,edge};
    }
  }
}

function *destinations(g,start,stats,action,band) {
  for (const {from,edge} of visible(g,[[start,null]],stats)) {
    const s = g.states[from];
    if (edge.action === action && (band === undefined || band === s.band)) yield {s,to:edge.to};
  }
}

function observedBand(timer,atMs) {
  if (atMs === undefined) return;
  return !timer || atMs < timer.due ? 0 : atMs === timer.due ? 1 : 2;
}

function advanceWork(g,positions,item,timer,stats) {
  const {type,requests,after,atMs} = item;
  const actions = type === "Restart" ? ["Crash","Reopen"] : [type];
  for (const label of actions) {
    const next = new Map(), band = observedBand(timer,atMs);
    for (const p of positions) {
      let action = label;
      if (label === "Claim") {
        const pending = p.ids.filter((id,i)=>pendingAt(g.states[p.vertex],i));
        if (!same(sorted(pending),sorted(requests.map(c=>c.attemptId)))) continue;
      } else if (label === "Handoff" || label === "Reclaim") {
        const slot = p.ids.indexOf(requests[0].attemptId);
        if (slot < 0) continue;
        action += "("+(slot+1)+")";
      }
      for (const {to} of destinations(g,p.vertex,stats,action,band))
        next.set([to,...p.ids].join("/"),{...p,vertex:to,work:[...p.work,{after,action,...(band !== undefined && {band})}]});
    }
    positions = [...next.values()];
  }
  return positions;
}

export function matchHistory(unit,g,run) {
  const history = committedHistory(run);
  if (!history.length) return {status:"empty",decisions:0};
  let positions = [];
  const inbox = [];
  const stats = {checked:0};
  let groups;
  try { groups = workByRevision(run.transport); }
  catch (e) { return {status:"mismatch",decision:1,reason:e.message}; }
  function following(cut,decision) {
    const v = cut.current.version;
    for (const item of groups.get(v) ?? []) {
      positions = advanceWork(g,positions,item,active(cut),stats);
      if (stats.open) return {status:"open",decision,reason:"matching budget"};
      if (!positions.length) return {status:"mismatch",decision,reason:"no matching "+item.type+" after revision "+v};
    }
    groups.delete(v);
  }
  for (const [n,h] of history.entries()) {
    const {input} = h, event = input.event;
    const cut = run.checkpoints[n], prev = run.checkpoints[n-1];
    const x = reading(unit,g,history.slice(0,n+1),cut,prev);
    const next = new Map(), rejected = new Set();
    const fail = reason=>({status:"mismatch",decision:n+1,event:x.event,reason});
    if (h.state !== x.tag || !n && !input.init || n && !event) return fail("inconsistent step");
    for (const msg of h.queued ?? []) inbox.push(msg);
    if (h.replay) {
      if (!prev || input.atMs !== history[n-1].input.atMs) return fail("clock change inside replay");
      const k = inbox.findIndex(msg=>!g.table.shape.deferred.some(([s,e])=>
        s === prev.current.state.tag && e === msg.kind));
      if (k < 0 || inbox[k].kind !== event.kind || !same(inbox[k].payload,event.payload))
        return fail("changed queued input");
      inbox.splice(k,1);
    }
    if (prev && (cut.current.version !== prev.current.version+1 ||
      !same(cut.commands.slice(0,prev.commands.length),prev.commands))) return fail("changed committed prefix");
    if ((prev?.commands.length ?? 0)+h.issued !== cut.commands.length) return fail("issue delta");
    if (g.ordered && prev && input.atMs < history[n-1].input.atMs) return fail("clock regression");
    if (h.ignored) {
      // An ignored caller can commit a new version. It corresponds to
      // stuttering only if *all* projected data is unchanged.
      const state = prev?.current.state.tag;
      if (!prev || event.attemptId || event.timerId || h.entered || h.replay || h.queued ||
        !unit.model.graph.plan.callers.includes(event.kind) ||
        g.table.shape.deferred.some(([s,e])=>s === state && event.kind === e) ||
        Object.hasOwn(unit.p.machine.source.states[state].on,event.kind) ||
        !same(cut,{...prev,current:{...prev.current,version:prev.current.version+1}}))
        return fail("changed ignored input");
      const problem = following(cut,n+1);
      if (problem) return problem;
      continue;
    }
    if (g.table.shape.local) {
      const gap = checkWait(g.table.shape.local,run.id,cut,prev,input);
      if (gap) return fail(gap);
    }
    const timer = prev && active(prev);
    const current = active(cut);
    if (cut.timers.filter(t=>t.status === "Active").length > 1) return fail("extra timer");
    if (timer) {
      const retained = cut.timers.find(t=>t.timerId === timer.timerId);
      const status = event.timerId ? "Fired" : x.entered ? "Cancelled" : "Active";
      if (!same({...timer,status},retained)) return fail("wrong alarm retirement");
    }
    if (x.entered && current) {
      const plan = g.table.shape.timers.find(t=>t.state === x.tag);
      if (!plan || current.due !== input.atMs+plan.delayMs || current.name !== plan.event)
        return fail("wrong scheduled alarm");
    }
    const band = observedBand(timer,input.atMs);
    if (event?.timerId && (!timer || timer.timerId !== event.timerId || timer.name !== event.kind ||
      timer.due !== event.payload.at || !band)) return fail("wrong alarm identity or deadline");
    function consider(vertex,p,retired) {
      const s = g.states[vertex], row = s.last[0];
      if (!!s.provisional !== !!history[n+1]?.replay) { rejected.add("transaction boundary"); return; }
      const gap = difference(x,g,row);
      if (gap) { rejected.add(gap); return; }
      const ids = assign(g,s,x,cut,p?.ids,retired);
      if (!ids) { rejected.add("attempt retirement"); return; }
      next.set([vertex,...ids].join("/"),{vertex,ids,rows:[...(p?.rows ?? []),row],work:p?.work ?? []});
    }
    if (!n) for (const v of g.starts) consider(v);
    else for (const p of positions) {
      const slot = event.attemptId ? p.ids.indexOf(event.attemptId) : -1;
      if (event.attemptId && slot < 0) { rejected.add("unmatched attempt"); continue; }
      const action = h.replay ? "Replay" : slot >= 0 ? "Settle("+(slot+1)+")" : event.timerId ? "Alarm" : input.route ? "Answer" : "Caller";
      const recovery = !input.adapter && event.kind.endsWith("::UncertainCrash");
      let start = p.vertex;
      for (const msg of h.queued ?? []) {
        const action = "Defer("+(g.kinds.indexOf(msg.kind)+1)+")";
        start = g.edges[start].find(e=>e.action === action)?.to;
        if (start === undefined) break;
      }
      if (start === undefined) { rejected.add("missing deferral"); continue; }
      for (const {s,to} of destinations(g,start,stats,action,band))
        if (g.table.moves[g.states[to].last[0]-1].event === event.kind &&
            (!recovery || abandonedAt(s,slot))) consider(to,p,slot);
      if (stats.open) return {status:"open",decision:n+1,reason:"matching budget"};
    }
    if (!next.size) return fail([...rejected].join(", ") || "no compatible scheduler transition");
    positions = [...next.values()];
    const problem = following(cut,n+1);
    if (problem) return problem;
  }
  if (groups.size) return {status:"mismatch",decision:history.length,reason:"unmatched worker revision"};
  if (!same(inbox,run.remainingInbox ?? []) || inbox.length && !unit.p.machine.terminalTags.has(run.state.tag))
    return {status:"mismatch",decision:history.length,reason:"different remaining queue"};
  return {status:"matched",decisions:history.length,rows:positions[0].rows,work:positions[0].work,
    compatible:positions.length,checked:stats.checked};
}
