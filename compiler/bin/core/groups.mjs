// Look for a transaction that consumes a waiting sequence. First solve
// for the same decisions as ordinary inputs. The queue probe delivers
// each of those concrete inputs early, from the same pre-release state.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { rowFilter } from "./finite.mjs";
import { observePublications } from "./evidence.mjs";
import { deliverEarly } from "./group-run.mjs";
import { matchHistory,reading } from "./history.mjs";
import { budget,replay } from "./replay.mjs";
import { agrees,decisions,routes,target } from "./routes.mjs";

function move(g,i) {
  return g.table.moves[g.states[i].last[0]-1];
}

function* close(g,at,path=[]) {
  const s = g.states[at];
  if (!s.provisional) {
    if (!s.inbox.length) yield path;
    return;
  }
  for (const e of g.edges[at]) if (e.action === "Replay")
    yield* close(g,e.to,[...path,{from:at,...e}]);
}

// Try to continue to a terminal using normal immediate replies. A
// successful continuation can leave a response permanently unanswered.
function finish(g,at) {
  const seen = new Set([at]), queue = [{at,path:[]}];
  for (const {at,path} of queue) {
    if (g.cells[g.states[at].pc].terminal) return path;
    if (path.length >= 10) continue;
    for (const e of g.edges[at]) {
      if (seen.has(e.to) || !/^(Claim|Handoff|Settle)/.test(e.action)) continue;
      if (/::(Expired|TimedOut|UncertainCrash)$/.test(move(g,e.to)?.event)) continue;
      seen.add(e.to);
      queue.push({at:e.to,path:[...path,{from:at,...e}]});
    }
  }
  return [];
}

export function groups(g) {
  if (!g.fifo) return [];
  const {path,queue} = routes(g), found = new Map();
  for (const from of queue) {
    const s = g.states[from], c = g.cells[s.pc];
    if (!s.inbox.length || s.provisional || !s.online || c.terminal) continue;
    const prefix = path(from);
    if (prefix.some(e=>["Regress","Replay","Ignore","Crash"].includes(e.action)) ||
        prefix.filter(e=>e.action.startsWith("Defer(")).length !== s.inbox.length) continue;
    for (const e of g.edges[from]) {
      const m = move(g,e.to);
      if (!g.states[e.to].provisional || !m?.entered) continue;
      for (const replays of close(g,e.to)) {
        if (replays.length !== s.inbox.length) continue;
        const key = JSON.stringify([c.tag,m.destination,s.inbox,replays.map(e=>move(g,e.to).edge)]);
        if (found.has(key)) continue;
        const chain = [...prefix,{from,...e},...replays];
        const posted = [];
        const guide = decisions(g,chain,posted), first = guide.length-replays.length-1;
        const suffix = finish(g,chain.at(-1).to);
        const extended = suffix.length ? decisions(g,[...chain,...suffix]) : guide;
        found.set(key,{first,size:replays.length,guide,posted,extended});
        if (found.size >= 128) return [...found.values()];
      }
    }
  }
  return [...found.values()].sort((a,b)=>b.size-a.size);
}

export async function reference(unit,g,group) {
  const {first,size,guide,extended} = group;
  const filter = rowFilter(unit,g.table);
  const gaps = new Set();
  for (const steps of new Set([extended,guide])) {
    const result = await replay(unit.p,unit.model,target(unit.model,steps),run=>{
      if (!agrees(steps,run) || run.followUp) return false;
      const start = run.history[first].input.atMs;
      return run.history.slice(first+1,first+size+1).every(h=>h.input.atMs === start);
    },{...budget,guide:steps,filter,cuts:true});
    if (result.observed) return {first,size,guide:steps,posted:group.posted,query:result.query,run:result.observed};
    for (const gap of result.gaps) gaps.add(gap);
  }
  return {reason:[...gaps].join(", ") || "no sampled reference path"};
}

// Use the actual handlers and storage cuts to locate the exact point
// where a temporal observation disappears at transaction boundaries.
export function visibility(unit,g,run) {
  const {history,checkpoints} = run;
  const cuts = history.map((_,i)=>({...reading(unit,g,history.slice(0,i+1),checkpoints[i],checkpoints[i-1]),
    revision:checkpoints[i].current.version,committed:!history[i+1]?.replay}));
  const differences = [];
  for (const {id,label} of g.table.shape.temporal) {
    function outstanding(committed) {
      let at;
      for (const c of cuts) if (!committed || c.committed) {
        if (c.triggers.includes(id)) at ??= c.revision;
        if (c.responses.includes(id)) at = undefined;
      }
      return at;
    }
    const internal = outstanding(false), external = outstanding(true);
    if (Boolean(internal) === Boolean(external)) continue;
    differences.push({id,key:"Live_"+label,unansweredDecision:internal,unansweredCommit:external,
      hidden:cuts.filter(c=>!c.committed && (c.triggers.includes(id) || c.responses.includes(id)))
        .map(c=>({state:c.tag,revision:c.revision,trigger:c.triggers.includes(id),response:c.responses.includes(id)}))});
  }
  return {terminal:cuts.at(-1).terminal,differences};
}

export async function transactions(unit,g,out,{limit=24,directory="."}={}) {
  const rows = [];
  for (const [index,candidate] of groups(g).entries()) {
    const {first,size,guide} = candidate;
    const row = {index,size,from:guide[first].from,release:guide[first].event,
      arrivals:candidate.posted.map(p=>p.kind),events:guide.slice(first+1).map(d=>d.event)};
    rows.push(row);
    if (index >= limit || unit.report.role !== "standalone" || !unit.p) {
      row.status = "skipped";
      row.reason = index >= limit ? "transaction budget" : "needs standalone executable";
      continue;
    }
    const ref = await reference(unit,g,candidate);
    if (!ref.run) {
      Object.assign(row,{status:"unresolved",reason:ref.reason,guide});
      continue;
    }
    const evidence = {reference:ref};
    const trace = "model/"+(directory === "." ? "" : directory+"/")+"group-"+index;
    // The reference is a real run with ordinary arrival times. A second
    // run delivers those inputs early. Never count the injected abort.
    observePublications(unit,ref.run,{trace:trace+"/reference"});
    try {
      const a = evidence.committed = await deliverEarly(unit.p,ref);
      observePublications(unit,a.run,{trace});
      const b = evidence.rollback = await deliverEarly(unit.p,ref,{abort:true});
      requireThat(same(a.groups.map(g=>g.prior),b.groups.map(g=>g.prior)),"Different inputs before rollback control");
      const {run} = a;
      Object.assign(row,{status:"replayed",correspondence:matchHistory(unit,g,run),...visibility(unit,g,run),
        before:run.checkpoints[first-1].current.version,after:run.checkpoints[first+size].current.version,
        states:run.history.slice(first,first+size+1).map(h=>h.state),end:run.state.tag,restored:b.end.inbox.length});
      unit.deferredHistories?.push({trace,run});
    } catch (e) {
      Object.assign(row,{status:"mismatch",reason:e.message.slice(0,240)});
    }
    const body = JSON.stringify(evidence,null,2)+"\n";
    row.digest = hash(body);
    if (out) {
      row.file = "group-"+index+".json";
      writeFileSync(join(out,row.file),body,{flag:"wx"});
    }
  }
  return rows;
}
