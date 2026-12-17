// Search is only for witnesses. The shortest symbolic paths may omit
// prerequisites, e.g. a sibling must finish before a cancellation, or a
// write only fails on its second attempt. Try concrete, guarded prefixes
// with actual pending requests. Every proposal still needs SQLite replay.
import { ContractError,sameValue } from "../../../runtime/src/index.ts";
import { alarmSamples } from "./event-boundary.mjs";
import { eventSamples } from "./event-words.mjs";
import { decideEarly } from "./early-input-run.mjs";
import { commitStep } from "./guided-replay.mjs";
import { fault,rebootInputs,valid } from "./source-inputs.mjs";

// Keep witness paths simple, even when unrelated states can defer.
export function directReplyStep(p,frame,input,gaps) {
  try {
    const next=decideEarly(p,frame,input);
    if (next?.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred) return next;
  } catch (e) {
    if (!(fault(e) || e instanceof ContractError)) throw e;
    gaps.add(e.name);
  }
}

// A reply may be late because a request was claimed late. Shift the
// handoff too, keeping the delay to an actual timeout unchanged. The pump
// must confirm this exact handoff time. Crashes and expiry use the store.
function* answers(p,h,{event,cell,value},frame,gaps,bounds) {
  const fields={now:frame.now,...cell.field && {[cell.field]:value}};
  const inputs=rebootInputs(p,{event,fields},frame,gaps);
  const vars={saved:frame.state.value,start:frame.context};
  for (const input of inputs) {
    if (!valid(p,input) || input.atMs>bounds.elapsedMs) continue;
    yield input;
    if (event.endsWith("::Expired") || event.endsWith("::UncertainCrash")) continue;
    for (const {atMs} of alarmSamples([input],h,vars,bounds.elapsedMs)) {
      if (atMs>input.atMs) yield {...input,atMs,claimAtMs:frame.now+(atMs-input.atMs)};
    }
  }
}

export function* replyPrefixes(plan,p,job,goals,found,explored,gaps,bounds) {
  // Only explore handlers with some route back to the target state.
  const ancestors=new Set([job.state]);
  const edges=plan.handlers.flatMap(h=>h.routes.map(r=>({h,to:r.to})));
  const incoming=Map.groupBy(edges,r=>r.to);
  for (const to of ancestors) for (const {h} of incoming.get(to)??[]) ancestors.add(h.from);
  const handlers=Map.groupBy(plan.handlers.filter(h=>h.routes.some(r=>ancestors.has(r.to))),h=>h.from);
  const paths=[[]],seen=new Set();
  for (const path of paths) {
    const frame=path.at(-1)?.frame, from=frame?.state.tag??null;
    if (from===job.state && frame.pending.some(c=>c.kind===job.operation)) {
      for (const {h,target} of goals) if (!found.has(target)) {
        const inputs=answers(p,h,target,frame,gaps,bounds);
        yield {path,frame,target,step:{from,inputs}};
      }
    }
    if (path.length>=bounds.steps-1) continue;
    for (const {event} of handlers.get(from)??[]) {
      const step={event,from,fields:{now:frame?.now??0}};
      const seeds=rebootInputs(p,step,frame,gaps).filter(i=>valid(p,i));
      for (const input of eventSamples(plan,step,frame,seeds)) {
        if (explored.decisions>=bounds.decisions || paths.length>=bounds.frontier) return;
        if (!valid(p,input) || input.atMs>bounds.elapsedMs) continue;
        explored.decisions++;
        const next=directReplyStep(p,frame,input,gaps), f=next?.frame;
        if (!f || !ancestors.has(f.state.tag)) continue;
        // Pruning can lose witnesses, never establish a proof.
        const key=JSON.stringify([f.state,f.pending.map(c=>c.kind),f.timers.map(t=>t.name)]);
        if (seen.has(key)) continue;
        seen.add(key);
        paths.push([...path,next]);
        break;
      }
    }
  }
}

// The model numbers active timers by position. Reconstruct SQLite's
// durable IDs for this fresh store, including cancelled and fired rows.
// A recorded history already carries the durable ID. The claim time
// belongs to the scheduler and is checked separately by scriptedRun.
export async function commitReplyStep(run,step,received,alarms,check,owner) {
  const {claimAtMs,...expected}=step.input;
  const entered=expected.init || (step.entries?.[0] ?? run.state().tag!==step.frame.state.tag);
  const active=alarms.filter(t=>t.status==="Active");
  if (expected.event?.timerId) {
    const id=expected.event.timerId;
    const fired=active[id-1]??active.find(t=>t.id===id);
    check(fired && fired.name===expected.event.kind && fired.due===expected.event.payload.at,
      "No matching active timer");
    expected.event={...expected.event,timerId:fired.id};
    fired.status="Fired";
  }
  const delivered=await commitStep(run,step,check);
  check(sameValue(received.at(-1),expected) && delivered.claimAtMs===claimAtMs,
    "Different input to the generated decision");
  const {db}=run.store;
  check(!step.frame.deferred.length && !db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get(),
    "Unexpected deferred input in SQLite");
  if (entered) {
    for (const t of active) if (t.status==="Active") t.status="Cancelled";
    for (const t of step.frame.timers) alarms.push({...t,id:alarms.length+1,owner,status:"Active"});
  }
  const timers=db.prepare("SELECT timer_id AS id, instance_id AS owner, name, due_at_ms AS due, status FROM timers ORDER BY timer_id").all();
  check(sameValue(timers,alarms),"SQLite saved different timer history");
  if (step.observation) check(sameValue(run.emits.splice(0),step.observation.emits),"Different committed emissions");
  return delivered;
}
