// Try a finite number of repetitions of TLC's actual decision sequence.
// Bind the selected cells in one query. Read the response facts again
// from real executions. Neither success nor failure proves repeatability.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { rowFilter } from "./finite.mjs";
import { observePair,observePublications } from "./evidence.mjs";
import { exercise } from "./pair-search.mjs";
import { PublicationError } from "./publication.mjs";
import { deliverEarly } from "./group-run.mjs";
import { budget,replay } from "./replay.mjs";
import { difference,reading,matchHistory } from "./history.mjs";
import { agrees,target,turns } from "./routes.mjs";

export function compareCuts(unit,g,guide,run) {
  requireThat(agrees(guide,run) && guide.length === run.checkpoints?.length &&
    !run.followUp,"Different committed history");
  for (const [i,d] of guide.entries()) {
    const x = reading(unit,g,run.history.slice(0,i+1),run.checkpoints[i],run.checkpoints[i-1]);
    const gap = difference(x,g,d.row);
    requireThat(!gap,"Different "+gap+" at decision "+(i+1));
  }
}

async function attempt(unit,peer,g,guide,filter,posted) {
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
  if (!posted.length) return result;
  const transaction = await deliverEarly(unit.p,{guide,posted,run:result.observed});
  compareCuts(unit,g,guide,transaction.run);
  const {run,...details} = transaction;
  return {...result,observed:run,transaction:details};
}

// A model may choose an infeasible observation of a perfectly real
// decision. Keep the original result unresolved and independently check
// where an execution of the same events differs on the full graph.
async function nearby(unit,g,guide) {
  if (unit.report.role !== "standalone" || guide.some(d=>d.queuedAt !== undefined)) return;
  const result = await replay(unit.p,unit.model,target(unit.model,guide),run=>agrees(guide,run),
    {...budget,guide,cuts:true});
  const run = result.observed;
  if (!run) return;
  for (const [i,d] of guide.entries()) {
    const x = reading(unit,g,run.history.slice(0,i+1),run.checkpoints[i]);
    const gap = difference(x,g,d.row);
    if (gap) return {...result,divergence:{decision:i+1,field:gap,atMs:run.history[i].input.atMs}};
  }
  if (run.followUp) return {...result,divergence:{decision:guide.length+1,field:"additional commit"}};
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
    if (result.trace.some(s=>s.next === "Ignore")) {
      row.reason = "ignored input in deferred transaction";
      continue;
    }
    if (unit.report.role === "task") { row.reason = "a local return needs its linked worker"; continue; }
    if (result.trace.some(s=>s.next === "Regress")) { row.reason = "requires clock regression"; continue; }
    if (count*result.trace.length > 8192) { row.reason = "model path budget"; continue; }
    const {guide,posted,prefix,period} = turns(g,result,count);
    if (posted.some(p=>p.handled === undefined) && (!posted.some(p=>p.handled !== undefined) ||
        !g.cells[g.states[result.trace.at(-1).vertex].pc].terminal)) {
      row.reason = "unconsumed input at a nonterminal frontier";
      continue;
    }
    const idle = !period && result.trace.slice(result.loop).every(s=>s.next === "Next");
    if (!period && (!idle || unit.report.role !== "standalone")) {
      row.reason = "no repeated decisions";
      continue;
    }
    if (guide.length > budget.steps) { row.reason = "decision budget"; continue; }
    Object.assign(row,{prefix,period,count:idle ? 0 : count});
    let evidence;
    try { evidence = await attempt(unit,peer,g,guide,filter,posted); }
    catch (e) {
      if (e instanceof PublicationError) throw e;
      Object.assign(row,{status:"unresolved",reason:e.message.slice(0,240)});
      evidence = await nearby(unit,g,guide);
      if (!evidence) continue;
      row.divergence = evidence.divergence;
    }
    const trace = "model/cycle-"+row.index;
    row.correspondence = matchHistory(unit,g,evidence.observed);
    if (unit.report.role === "worker") {
      unit.queueRuns?.push({trace,queue:evidence.queue});
      row.published = evidence.published;
      observePair(peer,unit,evidence,trace);
    } else observePublications(unit,evidence.observed,{trace});
    const {history,state,reboots,wake,reopenedWake} = evidence.observed;
    if (idle) {
      row.wake = {initial:wake,afterReopen:reopenedWake};
      row.terminal = unit.p.machine.terminalTags.has(state.tag);
      row.blocked = wake.kind === "Blocked" && same(wake,reopenedWake) &&
        !unit.p.machine.terminalTags.has(state.tag) &&
        !evidence.observed.pending.length && !evidence.observed.timers.some(t=>t.status === "Active");
    }
    Object.assign(row,{status:row.divergence ? "diverged" : idle ? "prefix" : "replayed",
      scope:"committed decisions with synthetic replies",
      ...(evidence.transaction && {deferred:posted.length,groups:evidence.transaction.groups.length,
        remaining:evidence.observed.remainingInbox.length}),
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
