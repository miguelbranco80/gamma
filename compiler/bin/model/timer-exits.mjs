// From a real idle exit, check a suffix in which the only inputs are
// the newly armed timers. Verify every handler route before considering
// a concrete run. Calendar time and storage progress remain assumptions.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { decision, commitStep } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { checkCommands } from "./replay-commands.mjs";

const maxTimers = 8;
const id = "sample";

function route(plan,from,name) {
  const candidates = plan.handlers.filter(h=>h.from===from && h.event===name);
  if (candidates.length===1 && candidates[0].routes.length) return candidates[0];
}

function enters(r,to) {
  return r.entered && r.to===to && !r.sends.length && !r.localReplies.length;
}

// If the caller has several outcomes, start the claim only on the
// demonstrated entry. Do not turn one valid input into a universal rule.
function follow(plan,m,exit) {
  const {before,after,trace} = exit;
  const trigger = trace.at(-1).event;
  const caller = route(plan,before.state.tag,trigger);
  if (!caller || !m.inputs.events.has(trigger)) return;
  let state = after.state.tag;
  if (!caller.routes.some(r=>enters(r,state))) return;
  const all = caller.routes.every(r=>enters(r,state));
  const timers = [];
  while (timers.length<maxTimers && !timers.some(t=>t.from===state)) {
    const alarm = plan.timers.find(t=>t.state===state);
    if (!alarm || alarm.delayMs<=0 || m.source.states[state].timer!==alarm.event ||
        !m.inputs.timers.has(alarm.event)) return;
    const h = route(plan,state,alarm.event);
    const to = h?.routes[0].to;
    if (!h || !h.routes.every(r=>enters(r,to))) return;
    timers.push({from:state,event:alarm.event,delayMs:alarm.delayMs,to,line:h.line,routes:h.routes.length});
    if (m.terminalTags.has(to) && plan.states.find(s=>s.tag===to)?.terminal)
      return {trigger,line:caller.line,all,from:before.state.tag,timers,to};
    state = to;
  }
}

// Work in the very same SQLite store as the idle witness. The exit
// evidence has its own copy of the trace ending at the caller.
export async function timerExit(plan,p,run,exit,frame,issued) {
  if (frame.pending.length || frame.timers.length!==1 || frame.deferred.length || frame.waiting) return;
  const chain = follow(plan,p.machine,exit);
  if (!chain) return;
  const startMs = frame.now, offset = run.trace.length;
  try {
    for (const alarm of chain.timers) {
      const due = frame.now+alarm.delayMs;
      if (!Number.isSafeInteger(due)) return;
      const name = alarm.event;
      const active = run.store.findDueTimers(id,Number.MAX_SAFE_INTEGER);
      const wake = run.wake();
      requireThat(frame.state.tag===alarm.from && same(frame.timers,[{name,due}]) &&
        active.length===1 && active[0].name===name && active[0].dueAtMs===due &&
        wake.kind==="DueAt" && wake.dueAtMs===due && wake.timerName===name &&
        !run.store.findDueTimers(id,due-1).length,"Saved alarm or next wake differs from source");
      const input = {event:{kind:name,timerId:1,payload:{at:due}},atMs:due};
      const next = decision(p,frame,input);
      requireThat(next.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred &&
        next.frame.state.tag===alarm.to && !next.frame.pending.length && !next.frame.waiting &&
        !next.frame.deferred.length,"Generated step differs from timer routes");
      await commitStep(run,{input,...next});
      checkCommands(run,issued,next);
      frame = next.frame;
      requireThat(same(run.state(),frame.state) && same(run.store.getContext(id),frame.context),
        "Saved timer outcome differs from generated step");
    }
    requireThat(!frame.timers.length && run.wake().kind==="Blocked" &&
      !run.store.findDueTimers(id,Number.MAX_SAFE_INTEGER).length &&
      run.store.db.prepare("SELECT is_terminal AS done FROM envelopes WHERE id=?").get(id).done===1 &&
      !run.store.db.prepare("SELECT 1 FROM deferred_inbox").get(),"Expected a finished instance");
    return {status:"replayed",...chain,startMs,elapsedMs:frame.now-startMs,trace:run.trace.slice(offset),
      scope:"Assume each named timer commits next in this build. All routes of those handlers enter the listed states. SQLite fired at the exact due times. No delivery or wall-clock completion guarantee."};
  } catch (e) {
    if (e instanceof ArithmeticError || e instanceof ProtocolError || e instanceof ContractError ||
        e instanceof RefinementError) return {status:"skipped",reason:e.message};
    return {status:"disagreement",disagreement:{check:"idle exit timers",chain,reason:e.message}};
  }
}

function duration(ms) {
  for (const [unit,size] of [["d",86400000],["h",3600000],["m",60000],["s",1000]])
    if (ms%size===0) return ms/size+unit;
  return ms+"ms";
}

export function timerExitLines(f) {
  if (f?.status!=="replayed") return [];
  const first = f.timers[0];
  const start = f.all ? "Every committed "+f.trigger+" in "+f.from+" enters "+first.from+"." :
    "SQLite · "+f.trigger+" took "+f.from+" to "+first.from+".";
  const names = f.timers.map(t=>t.event).join(" → ");
  const fire = f.timers.length===1 ? names+" commits next" : names+" commit next in order";
  return [start+" If "+fire+", Gamma reaches "+f.to+".",
    "SQLite · "+names+" fired on schedule. Reached "+f.to+" after "+duration(f.elapsedMs)+" without another call."];
}
