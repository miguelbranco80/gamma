// Find a real firing before entry to the receiving state. The symbolic
// path is only a schedule suggestion. No queue fact enters the proof of
// the handler, and only a fresh SQLite replay can supply an example.
import {ContractError} from "../../../runtime/src/index.ts";
import {decideEarly} from "./early-input-run.mjs";
import {alarmSamples} from "./event-boundary.mjs";
import {eventSamples} from "./event-words.mjs";
import {and,or} from "./induction-logic.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {proposals,rename} from "./source-prefix.mjs";

// Work back from the entry that triggers replay. Each intervening state
// must defer this alarm. A stay preserves the earlier arming clock.
function schedule(path,machine,claim) {
  const states=machine.source.states;
  const now=i=>rename(path[i].h.vars.now,i);
  const last=path.length-1,{mode}=path[last].target;
  const caller=mode==="caller",trigger=last-1-Number(caller);
  if (trigger<1 || !path[trigger].r.entered) return "false";
  // One queued caller can update the state before this alarm runs.
  // Its handler shares the release clock, even after an earlier arrival.
  if (caller) {
    const earlier=path[last-1].h.event, source=states[path[trigger].h.from];
    if (!machine.inputs.events.has(earlier) || source.timer!==claim.event ||
        !source.defer.includes(earlier)) return "false";
  }
  const due=[];
  let exit=trigger;
  for (let i=trigger-1;i>=0;i--) {
    const {entered,to}=path[i].r;
    if (!entered) continue;
    if (!states[to]?.defer.includes(claim.event)) break;
    const source=claim.deferredFrom.find(t=>t.state===to);
    if (source) due.push("(<= (+ "+now(i)+" "+source.delayMs+") "+now(exit)+")");
    if (caller) break;
    exit=i;
  }
  const enough=mode==="pair" ?
    or(due.flatMap((a,i)=>due.slice(0,i).map(b=>and([a,b])))) : or(due);
  return and(["(= "+now(last)+" "+now(trigger)+(caller?" "+now(last-1):"")+")",enough]);
}

export async function transferExamples(plan,p,claim,targets,{bounds,explored,gaps,found,replays,matches,replay}) {
  if (!claim.deferredFrom?.length) return;
  const states=p.machine.source.states, extra=new Set(), completed=new Set();
  const full=()=>explored.decisions>=bounds.decisions || explored.stores>=bounds.stores;
  const done=job=>full() || completed.has(job) || extra.has(job.target) ||
    job.mode==="single" && found.get(job.target)?.transfer;
  function decide(frame,input) {
    if (full() || !valid(p,input)) return;
    if (input.atMs>bounds.elapsedMs) { gaps.add("elapsedMs"); return; }
    explored.decisions++;
    try { return decideEarly(p,frame,input); }
    catch (e) {
      if (!(fault(e) || e instanceof ContractError)) throw e;
      gaps.add(e.name);
    }
  }
  async function visit(steps,job,i=0,path=[]) {
    const {target,mode}=job, caller=mode==="caller";
    const position=caller?2:1, size=mode==="single"?1:2;
    if (steps.length+Number(mode==="pair")>bounds.steps) { gaps.add("steps"); return; }
    const step=steps[i],last=i===steps.length-1-position;
    let frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==step.from) return;
    const source=states[step.from];
    if (caller && last && !frame.deferred.length) {
      const earlier=steps[i+1];
      for (const input of eventSamples(plan,earlier,frame,inputsFor(p,earlier,frame,gaps))) {
        if (done(job)) return;
        const queued=decide(frame,{atMs:frame.now,event:{...input.event,eventId:"before-alarm"}});
        if (queued?.steps[0].deferred) await visit(steps,job,i,[...path,queued]);
      }
      return;
    }
    // Fire only a due live timer, never a synthetic caller with the
    // same event name. Re-entry can give a second firing the same name.
    if ((!caller || last) && source?.timer===claim.event && source.defer.includes(claim.event) &&
        frame.deferred.length<size) {
      const [alarm]=inputsFor(p,{event:claim.event,fields:step.fields},frame,gaps);
      if (alarm && alarm.atMs<=step.fields.now) {
        const fired=decide(frame,alarm);
        if (!fired?.steps[0].deferred) return;
        path=[...path,fired];
        frame=fired.frame;
      }
    }
    if (last && frame.deferred.length!==size) return;
    // Prefer a short, visibly aged example. The solver's clock remains
    // available when a caller guard or the replay requires another time.
    function* inputs() {
      for (const input of eventSamples(plan,step,frame,inputsFor(p,step,frame,gaps))) {
        if (p.machine.inputs.events.has(input.event?.kind)) {
          const atMs=frame.now+Number(last);
          if (atMs!==input.atMs && atMs<=bounds.elapsedMs)
            yield* alarmSamples([{...input,atMs}],targets[0].h,last && {start:frame.context,saved:frame.state.value},bounds.elapsedMs);
        }
        yield input;
      }
    }
    for (const input of inputs()) {
      if (done(job)) return;
      if (p.machine.inputs.events.has(input.event?.kind)) input.event.eventId="transfer-"+i;
      const next=decide(frame,input);
      if (!next || next.steps[0].deferred || next.steps[0].ignored) continue;
      const more=[...path,next];
      if (!last) {
        if (next.frame.state.tag===step.to) await visit(steps,job,i+1,more);
        continue;
      }
      const prior=next.states[position-1], decision=next.steps[position];
      if (!next.entries[0] || prior?.tag!==claim.state || decision?.phase!=="Replay" ||
          (caller && (next.steps[1].event!==steps[i+1].event || next.steps[1].ignored)) ||
          decision.event!==claim.event || decision.ignored ||
          !matches(target,{start:frame.context,saved:prior.value,now:input.atMs,input:frame.deferred[position-1].payload})) continue;
      explored.stores++;
      try {
        const run=await replay(more,target,position);
        completed.add(job);
        if (!found.has(target)) found.set(target,run);
        else {
          replays.push({example:[...found.keys()].indexOf(target),...run});
          extra.add(target);
        }
        return;
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  // The receiving state may itself arm an identically named timer. Its
  // delay is irrelevant to this earlier firing. Keep any other timers in
  // the prefix, and preserve the original per-goal and store budgets.
  const timers=plan.timers.filter(t=>t.state!==claim.state || t.event!==claim.event);
  const modes=["single","pair"];
  if (claim.deferredFrom.some(t=>states[t.state].defer.some(k=>p.machine.inputs.events.has(k)))) modes.push("caller");
  const jobs=modes.flatMap(mode=>targets.map(t=>({...t,target:{target:t.target,mode}})));
  const search={explored:{assignments:0}};
  for (const {steps,target} of proposals({...plan,timers},jobs,search,gaps,bounds,path=>schedule(path,p.machine,claim))) {
    if (full()) break;
    if (!done(target)) await visit(steps,target);
  }
}
