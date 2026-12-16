// Reconstruct real caller histories with the generated guards active.
// Check the number in the committed state, the event passed to step,
// timer identities and the fate of each original pending attempt.
import { sameValue as same } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

function verify(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

function snapshot(run,next,rows) {
  const state = run.state(), context = run.store.getContext("sample");
  const pending = rows.filter(r=>["Pending","Dispatched"].includes(r.status)).map(r=>r.attemptId);
  const timers = run.store.findDueTimers("sample",Number.MAX_SAFE_INTEGER);
  const frame = next.frame;
  verify(same(state,frame.state) && same(context,frame.context) &&
    same(frame.pending.map(c=>c.attemptId),pending) &&
    same(frame.timers,timers.map(t=>({name:t.name,due:t.dueAtMs}))),"Different stored data, alarms or requests");
  return {state,context,pending,timers};
}

function observe(run,row,prior,final,rows,trace) {
  const {event,atMs} = trace.at(-1);
  const vars = {saved:prior.state.value,input:event.payload,start:prior.context};
  const before = observed(vars,row.key), proposed = observed(vars,row.input);
  const after = observed({saved:final.state.value},row.key);
  const low = row.low===undefined ? -Infinity : observed(vars,row.low);
  const high = row.high===undefined ? Infinity : observed(vars,row.high);
  verify([before,proposed,after].every(Number.isSafeInteger) && low<=high &&
    after===Math.min(high,Math.max(low,proposed)),"Stored number contradicts the update rule");
  const cancelled = prior.pending.filter(id=>rows.find(r=>r.attemptId===id)?.status==="Cancelled");
  if (row.entry!==null) verify(same(row.entry ? prior.pending : [],cancelled),"Unexpected retired requests");
  let timer;
  if (row.timer) {
    const find = snapshot=>snapshot.timers.find(t=>t.name===row.timer);
    timer = {before:find(prior),after:find(final)};
    requireThat(timer.before && timer.after,"No active timer for this example");
    const status = run.store.db.prepare("SELECT status FROM timers WHERE timer_id=?").get(timer.before.timerId)?.status;
    const replaced = timer.after.timerId>timer.before.timerId && status==="Cancelled";
    verify((replaced || (same(timer.before,timer.after) && status==="Active")) &&
      (row.entry===null || replaced===row.entry),"Unexpected timer generation");
  }
  const cases = [proposed<before ? "lower" : proposed>before ? "higher" : "equal"];
  if (row.kind==="clamp") {
    if (proposed<low) cases.push("floor");
    if (proposed>high) cases.push("ceiling");
    if (low<proposed && proposed<high && proposed!==before) cases.push("inside");
  }
  return {before,proposed,after,cases,atMs,timer,cancelled,prior,final,trace};
}

async function replay(p,fresh,row,steps,gaps) {
  let actual;
  const machine = {...fresh.machine,step(...args) {
    actual = structuredClone({event:args[1],atMs:args[3]});
    return fresh.machine.step(...args);
  }};
  return scriptedRun({machine},async run=>{
    const trace = [], issued = [];
    let frame, prior;
    for (const s of steps) {
      requireThat((frame?.state.tag??null)===s.from,"Different update prefix");
      const input = inputsFor(p,s,frame,gaps).find(x=>valid(p,x));
      requireThat(input,"Invalid update input");
      const submitted = structuredClone(input), next = decision(p,frame,input);
      frame=next.frame;
      requireThat(frame && frame.state.tag===(s.to??row.state) && next.steps.length===1 &&
        !next.steps[0].deferred && !next.steps[0].ignored && !frame.deferred.length,"Different update route");
      const delivered = await commitStep(run,{input,...next});
      trace.push({atMs:input.atMs,...delivered});
      const rows = checkCommands(run,issued,next), final = snapshot(run,next,rows);
      if (s===steps.at(-1)) {
        verify(same(actual,submitted),"Runner changed the caller input");
        return observe(run,row,prior,final,rows,trace);
      }
      prior=final;
    }
  });
}

export async function replayUpdates(compiler,file,plan,checks,result,gaps) {
  const p = await enforcedProgram(compiler,file);
  requireThat(p.info.digest===plan.digest,"Build changed during numeric update check");
  if (p.machine.local) { gaps.add("local peer"); return; }
  const fresh = await program(compiler,file,p);
  const targets = [];
  for (const {h,row,conditions} of checks) {
    for (const [i,{goal,name}] of conditions.entries()) {
      const target = {row,name};
      // Try the same starting value and a visible clock shift for all
      // three directions. No such choices occur in the archived proof.
      if (i<3) targets.push({h,target,goal:and([goal,"(= "+h.vars.now+" 1000)",
        "(= "+h.vars[row.key]+" 2)","(= "+h.vars[row.input]+" "+(1+i)+")"])});
      targets.push({h,target,goal});
    }
  }
  const missing = new Set(checks.map(q=>q.row)), extra = new Set();
  for (const {steps,target:{row,name}} of proposals(plan,targets,result,extra,result.bounds)) {
    if (!missing.has(row) || row.examples.some(x=>x.name===name)) continue;
    if (result.explored.stores>=result.bounds.stores) { gaps.add("update stores"); break; }
    result.explored.stores++;
    try {
      const sample = await replay(p,fresh,row,steps,gaps);
      if (!sample.cases.includes(name)) continue;
      row.examples.push({name,...sample});
      if (row.examples.length===row.cases.length) {
        row.status="proved";
        missing.delete(row);
        if (!missing.size) return;
      }
    } catch (e) {
      if (e instanceof RequestMismatch) { result.disagreement=e.message; return; }
      gaps.add(e.message.slice(0,120));
    }
  }
  for (const g of extra) gaps.add(g);
  if (missing.size) gaps.add("Missing SQLite update examples");
}
