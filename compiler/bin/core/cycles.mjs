// Try a finite number of repetitions of TLC's actual decision sequence.
// Bind the selected cells in one query. Read the response facts again
// from real executions. Neither success nor failure proves repeatability.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { rowFilter } from "./finite.mjs";
import { exercise } from "./pair-search.mjs";
import { budget,observation,replay } from "./replay.mjs";
import { agrees,target,turns } from "./routes.mjs";

export function compareCuts(unit,g,guide,run) {
  requireThat(agrees(guide,run) && guide.length === run.checkpoints?.length &&
    !run.followUp,"Different committed history");
  const live = new Map(unit.qs.filter(q=>q.kind === "liveness").map(q=>[q.id,q.term]));
  for (const [i,d] of guide.entries()) {
    const row = g.table.moves[d.row-1];
    const c = g.cells[row.to];
    const cut = run.checkpoints[i];
    const state = cut.current.state;
    const observed = {result:"committed",history:run.history.slice(0,i+1),state,
      commands:cut.commands,pending:cut.pending};
    const check = (ok,name)=>requireThat(ok,"Different "+name+" at decision "+(i+1));
    check(state.tag === c.tag && c.terminal === unit.p.machine.terminalTags.has(state.tag),"state");
    check(same(c.calls.toSorted(),cut.pending.toSorted()),"live requests");
    check(c.tickets === cut.tickets,"outstanding tickets");
    check(c.armed === cut.timers.some(t=>t.status === "Active"),"active timer");
    for (const [op,n] of Object.entries(c.counts)) {
      const count = cut.commands.filter(cmd=>cmd.kind === op).length;
      check(Math.min(count,g.table.shape.counts[op]+1) === n,"issue count for "+op);
    }
    for (const {id} of g.table.shape.temporal) {
      const [op,left,right] = live.get(id);
      check(op === "leads","response formula");
      const test = term=>observation(unit.p,{term},observed).holds;
      check(test(left) === c.triggers.includes(id),"trigger for "+id);
      check(test(right) === c.responses.includes(id),"response for "+id);
    }
  }
}

async function attempt(unit,peer,g,guide,filter) {
  const goal = target(unit.model,guide), route = {guide,filter};
  if (unit.report.role === "worker") {
    const size = g.cells[g.table.moves[guide[0].row-1].to].tickets;
    const pair = await exercise(peer,unit,goal,size,route);
    requireThat(!pair.gap && pair.observed,pair.gap ?? "Missing worker execution");
    compareCuts(unit,g,guide,pair.observed);
    return pair;
  }
  let difference;
  const accept = run=>{
    try { compareCuts(unit,g,guide,run); return true; }
    catch (e) { difference ??= e.message; return false; }
  };
  const result = await replay(unit.p,unit.model,goal,accept,{...budget,...route,cuts:true});
  requireThat(result.observed,difference || result.gaps.join(", ") || "No sampled execution");
  return result;
}

// Several independent claims may fail on the same loop. Keep one
// observation of that prefix and link each claim to it.
export async function cycles(unit,peer,g,results,out,{count=3,limit=8}={}) {
  const records = new Map(), filter = rowFilter(unit,g.table);
  for (const result of results) {
    if (!result.trace) continue;
    const key = JSON.stringify([result.loop,result.trace.map(t=>[t.vertex,t.next])]);
    if (records.has(key)) {
      records.get(key).claims.push(result.key);
      continue;
    }
    const row = {index:records.size,claims:[result.key],status:"skipped"};
    records.set(key,row);
    if (row.index >= limit) { row.reason = "replay budget"; continue; }
    if (!unit.p || unit.report.role === "worker" && !peer?.p) {
      row.reason = "missing executable or caller";
      continue;
    }
    if (result.trace.some(s=>s.next === "Regress")) { row.reason = "requires clock regression"; continue; }
    if (count*result.trace.length > 8192) { row.reason = "model path budget"; continue; }
    const {guide,prefix,period} = turns(g,result,count);
    const idle = !period && result.trace.slice(result.loop).every(s=>s.next === "Next");
    if (!period && (!idle || unit.report.role !== "standalone")) {
      row.reason = "no repeated decisions";
      continue;
    }
    if (guide.length > budget.steps) { row.reason = "decision budget"; continue; }
    Object.assign(row,{prefix,period,count:idle ? 0 : count});
    let evidence;
    try { evidence = await attempt(unit,peer,g,guide,filter); }
    catch (e) {
      Object.assign(row,{status:"unresolved",reason:e.message.slice(0,240)});
      continue;
    }
    const {history,state,reboots,wake,reopenedWake} = evidence.observed;
    if (idle) {
      row.wake = {initial:wake,afterReopen:reopenedWake};
      row.blocked = wake.kind === "Blocked" && same(wake,reopenedWake) &&
        !unit.p.machine.terminalTags.has(state.tag) &&
        !evidence.observed.pending.length && !evidence.observed.timers.some(t=>t.status === "Active");
    }
    Object.assign(row,{status:idle ? "prefix" : "replayed",scope:"committed decisions with synthetic replies",
      decisions:history.length,elapsedMs:history.at(-1).input.atMs-history[0].input.atMs,
      state:state.tag,waiting:evidence.waiting?.length,reboots:reboots?.length ?? 0,
      adapterUncertainty:history.filter(h=>h.input.adapter && h.input.event.kind.endsWith("::UncertainCrash")).length});
    const body = JSON.stringify({guide,prefix,period,count:row.count,evidence},null,2)+"\n";
    row.digest = hash(body);
    if (out) {
      row.file = "cycle-"+row.index+".json";
      writeFileSync(join(out,row.file),body,{flag:"wx"});
    }
  }
  return [...records.values()];
}
