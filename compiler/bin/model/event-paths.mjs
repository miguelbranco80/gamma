// Supply only inputs to the ordinary graph walk. A FIFO replay belongs
// to its triggering dispatch. The immediate expiry in a timer pump is
// a second commit, with its own input and no intervening caller.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {deferredInput} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {checkedStart} from "./start-replay.mjs";
import {requireThat} from "./load.mjs";

// Each example has a fresh SQLite store. It numbers timers ever issued,
// including those replaced by subsequent entries. The executable model
// numbers just the currently active timers, starting at one.
function clock() {
  let next=0, ids=[];
  const fired=new Map();
  function active(frame,input) {
    const {event,atMs}=input;
    if (event?.timerId===undefined) return input;
    const n=ids.indexOf(event.timerId), timer=frame?.timers[n];
    requireThat(timer && timer.name===event.kind && timer.due===event.payload?.at && timer.due<=atMs &&
      !frame.timers.some((t,i)=>t.due<timer.due || t.due===timer.due && i<n),
      "Event example differs from the active alarm");
    ids.splice(n,1);
    const indexed={...event,timerId:n+1};
    fired.set(indexed,event.timerId);
    return {...input,event:indexed};
  }
  function update(step) {
    for (const s of step.snapshots) {
      if (s.entered) ids=[];
      for (const _ of s.alarms) ids.push(++next);
    }
    requireThat(ids.length===step.frame.timers.length,"Event alarm inventory changed");
  }
  return {active,update,fired};
}

function commits(example) {
  const {inputs,afterPump}=example;
  requireThat(inputs.length>=2 && inputs[0].init && inputs[0].atMs===0,"Missing event example start");
  if (!afterPump) return inputs;
  const alarm=inputs.at(-1), {input}=afterPump;
  requireThat(alarm.event?.timerId && input.atMs===alarm.atMs && input.event?.kind===example.request?.kind+"::Expired" &&
    input.event.attemptId===example.request.attemptId && example.request.status==="Settled" &&
    input.event.payload?.at===input.atMs && !afterPump.afterPump,"Invalid expiry after an event example");
  return [...inputs,input];
}

function admissible(p,frame,input,consumed) {
  const {atMs,event}=input;
  requireThat(Number.isSafeInteger(atMs) && atMs>=(frame?.now??0) &&
    (frame ? event && !input.init : !event && input.init),"Invalid event example sequence");
  if (!event) return;
  if (p.machine.inputs.timers.has(event.kind)) {
    requireThat(event.timerId && event.attemptId===undefined,"Expected a live alarm");
  } else if (p.machine.inputs.events.has(event.kind)) {
    requireThat(event.timerId===undefined && event.attemptId===undefined && event.eventId &&
      !consumed.has(event.eventId),"Invalid or repeated caller receipt");
    consumed.add(event.eventId);
  } else {
    const cmd=frame.pending.find(c=>c.attemptId===event.attemptId);
    requireThat(cmd && event.claimGen===1 && event.timerId===undefined && event.kind.startsWith(cmd.kind+"::") &&
      !event.kind.endsWith("::UncertainCrash") && (!event.kind.endsWith("::Expired") ||
      Number.isSafeInteger(cmd.safeUntilMs) && cmd.safeUntilMs<=atMs),"No live command for event example");
  }
}

export function checkEventPaths(p,events,bounds,exercise) {
  if (events?.status!=="analyzed") return;
  requireThat(events.digest===p.info.digest,"Event examples belong to another build");
  const rows=checkedRules(events,p.info.digest);
  requireThat(rows.length===events.rows.filter(r=>r.status==="proved").length,"Changed event example evidence");
  const paths=rows.flatMap(r=>{
    requireThat(!r.replays || r.claim.boundary?.deferred?.length && r.replays.every(x=>x.batch),
      "Missing deferred event evidence");
    return [...r.examples,...(r.replays??[])];
  });
  return replayPaths(p,paths,bounds,exercise,false);
}

export function checkStartPaths(p,start,bounds,exercise) {
  if (start?.status!=="proved") return;
  requireThat(checkedStart(start,p.info.digest),"Changed start evidence or build");
  return replayPaths(p,start.examples,bounds,exercise,true);
}

function replayPaths(p,paths,bounds,exercise,initial) {
  if (!paths.length) return;
  const extra={available:paths.length,completed:0,attempts:0,skipped:0};
  const limit=(initial ? bounds.startSteps : bounds.eventSteps)??0;
  for (const example of paths) {
    const trace=initial ? [example.input] : commits(example);
    const last=initial ? 0 : example.inputs.length-1;
    if (trace.length>bounds.depth+1 || trace.length+extra.attempts>limit ||
        trace.some(x=>x.atMs>bounds.elapsedMs) || example.batch?.before.length>bounds.replay) {
      extra.skipped++;
      continue;
    }
    const alarms=clock(), consumed=new Set();
    let row={frames:[],trace:[]};
    for (const [i,raw] of trace.entries()) {
      const [frame]=row.frames;
      admissible(p,frame,raw,consumed);
      if (frame?.deferred.length>=bounds.replay && p.machine.source.states[frame.state.tag].defer.includes(raw.event.kind)) {
        extra.skipped++;
        break;
      }
      const input=alarms.active(frame,raw);
      const prefix=[...row.trace,input];
      extra.attempts++;
      const result=exercise(row,input,prefix,run=>{
        const step=run();
        requireThat(step.frame,initial ? "Start example no longer accepted" : "Event example no longer accepted");
        alarms.update(step);
        const end=i===last ? example : i===trace.length-1 ? example.afterPump : undefined;
        if (initial) requireThat(same(example.requests,step.frame.pending.map(c=>({
          attemptId:c.attemptId,kind:c.kind,payload:c.payload??null,readonly:!!c.readonly,
          timeoutMs:c.timeoutMs,safeUntilMs:c.safeUntilMs??null,status:"Pending",claimGen:0
        }))),"Changed committed start requests");
        if (end) requireThat(same(end.state,step.frame.state) && same(end.timers,step.frame.timers) &&
          same(end.views,step.observation.views) && same(end.batch?.emits??end.emits??[],step.observation.emits) &&
          (!end.batch || same(end.batch.inbox,step.frame.deferred.map(e=>deferredInput(e,alarms.fired)))),
          initial ? "Changed committed start snapshot" : "Changed committed event snapshot");
        return step;
      });
      if (result.change) return {extra,change:result.change,trace:prefix};
      if (result.blocked) break;
      requireThat(!result.done || i===trace.length-1,"Event example continues past completion");
      row={...result,trace:prefix};
    }
    if (row.trace.length===trace.length) extra.completed++;
  }
  return {extra};
}
