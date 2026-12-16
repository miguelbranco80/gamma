// Find an adapter answer that the timer can actually use. In particular,
// a well-typed record may still miss all the checks inside a timer handler.
import { enforcedProgram } from "./compare-rules.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat } from "./load.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { confirmWindow } from "./reply-window-run.mjs";

function targets(plan,rows,alarm) {
  const goals = [];
  for (const row of rows) {
    for (const h of plan.handlers.filter(h => h.from === row.state && h.event === (alarm ? row.timer : row.event))) {
      const ordered = [...h.routes].sort((a,b) => b.sends.length - a.sends.length);
      for (const r of ordered) goals.push({ h,goal:r.when,target:row });
    }
  }
  return goals;
}

function precededByReply(path) {
  const r = path.at(-1).target;
  const prior = path.at(-2);
  return prior?.h.event === r.event && prior.h.from === r.state && !prior.r.entered ? "true" : "false";
}

function* seeds(p,steps,result,gaps) {
  const path = [];
  let frame;
  for (const [i,step] of steps.entries()) {
    if ((frame?.state.tag ?? null) !== step.from) return;
    const inputs = inputsFor(p,step,frame,gaps).filter(s => valid(p,s));
    if (i === steps.length-1) {
      for (const { event } of inputs) yield { path,frame,event };
      return;
    }
    let advanced = false;
    for (const input of inputs) {
      if (result.explored.decisions >= result.bounds.decisions) return;
      result.explored.decisions++;
      let next;
      try { next = decision(p,frame,input); }
      catch (e) { gaps.add(e.name); continue; }
      if (next.frame?.state.tag !== step.to || next.frame.deferred.length || next.steps.length !== 1) continue;
      frame = next.frame;
      path.push(input);
      advanced = true;
      break;
    }
    if (!advanced) return;
  }
}

export async function replayWindows(compiler,file,plan,result,gaps) {
  const probe = await enforcedProgram(compiler,file);
  requireThat(probe.info.digest === plan.digest,"Build changed during reply window checks");
  if (probe.machine.local) { gaps.add("local peer needed"); return; }
  const p = await enforcedProgram(compiler,file,probe);
  result.program = p.info;
  const { bounds,explored:x } = result;
  const tried = new Set();
  for (const alarm of [true,false]) {
    const todo = result.rows.filter(r => !r.sample);
    if (!todo.length) break;
    const goals = targets(plan,todo,alarm);
    const stats = { explored:{ paths:0,satisfiable:0,assignments:x.assignments } };
    for (const { steps,target:row } of proposals(plan,goals,stats,gaps,bounds,alarm ? precededByReply : undefined)) {
      if (row.sample) continue;
      for (const seed of seeds(p,alarm ? steps.slice(0,-1) : steps,result,gaps)) {
        const key = JSON.stringify([row.line,row.field,seed.path,seed.event]);
        if (tried.has(key)) continue;
        tried.add(key);
        try {
          const sample = await confirmWindow(p,seed,row,result);
          if (sample) { row.sample = sample; row.status = "witnessed"; }
        } catch (e) { gaps.add(e.message.slice(0,140)); }
        if (row.sample || result.disagreement || x.runs >= bounds.runs) break;
      }
      if (result.disagreement || x.runs >= bounds.runs || x.decisions >= bounds.decisions) break;
      if (todo.every(r => r.sample)) break;
    }
    x.paths += stats.explored.paths;
    x.satisfiable += stats.explored.satisfiable;
    x.assignments = stats.explored.assignments;
    if (result.disagreement) return;
    if (x.runs >= bounds.runs || x.decisions >= bounds.decisions) { gaps.add("reply window budget"); return; }
  }
}
