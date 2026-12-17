// One fresh SQLite store per clock reading. A proposed history has no
// authority over the stored date, active generation or adapter handoff.
import {checkEarly as agree} from "./early-input-run.mjs";
import {commitStep} from "./guided-replay.mjs";
import {pumpIssue} from "./issue-pump.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {checkCommands} from "./replay-commands.mjs";
import {scriptedRun} from "./scripted-run.mjs";

export const instant=(state,key)=>key.split(".").slice(1).reduce((o,k)=>o?.[wireKey(k)],state.value);
const active=run=>run.store.findDueTimers("sample",Number.MAX_SAFE_INTEGER)
  .map(({name,timerId,dueAtMs})=>({name,timerId,dueAtMs}));

function snapshot(p,run,step,issued,settled) {
  const {store}=run, {frame,observation}=step;
  const state=run.state(), timers=active(run);
  agree(same(state,frame.state),"SQLite committed a different state");
  const views=Object.fromEntries(Object.entries(p.views).map(([k,v])=>[k,v(state)]));
  const row=store.db.prepare("SELECT is_terminal, next_attempt_id FROM envelopes WHERE id='sample'").get();
  agree(!store.db.isTransaction && row?.next_attempt_id===frame.next && row.is_terminal===Number(observation.done) &&
    same(frame.context,store.getContext("sample")) && same(views,observation.views) &&
    same(timers.map(t=>({name:t.name,due:t.dueAtMs})),frame.timers) &&
    !store.db.prepare("SELECT 1 FROM deferred_inbox").get() && !run.emits.length,
    "SQLite saved a different state, view, timer or effect");
  const rows=checkCommands(run,issued,step);
  if (step.input.event?.attemptId) settled.add(step.input.event.attemptId);
  for (const r of rows) {
    const live=frame.pending.some(c=>c.attemptId===r.attemptId);
    const status=settled.has(r.attemptId)?"Settled":!live?"Cancelled":r.claimGen?"Dispatched":"Pending";
    agree(r.status===status,"Different stored attempt status");
  }
  return {state,timers,views};
}

export async function replayClock(p,path,step,key,{pumpAt,quietAt}={}) {
  const observed=[], machine=observingInputs(p.machine,observed);
  return scriptedRun({...p,machine},async run=>{
    const issued=[], settled=new Set();
    async function commit(s) {
      const {claimAtMs,...expected}=s.input;
      const count=observed.length;
      const input=await commitStep(run,structuredClone(s),agree);
      if (expected.event?.timerId) expected.event={...expected.event,timerId:input.event.timerId};
      agree(observed.length===count+1 && same(observed[count],expected) && input.claimAtMs===claimAtMs,
        "Different input or clock at the generated decision");
      const saved=snapshot(p,run,s,issued,settled);
      return {...saved,input:{...input,atMs:s.input.atMs}};
    }
    let prior;
    for (const s of path) prior=await commit(s);
    requireThat(prior?.timers.length===1,"Need one active timer");
    const [alarm]=prior.timers, saved=instant(prior.state,key);
    requireThat(Number.isSafeInteger(saved),"No saved instant");
    const {state,timers,views,input}=await commit(step);
    if (input.event.timerId) agree(input.event.timerId===alarm.timerId,"Fired a different alarm");
    const commands=step.queued.flat();
    const result={input,alarm,saved,state,timers,views,commands};
    if (quietAt!==undefined) {
      // The earlier history fired here. Work may still start on a pump
      // without an alarm, so exclude other requests from this trial.
      requireThat(!step.frame.pending.length && timers.length===1 && timers[0].dueAtMs>quietAt,
        "No isolated later alarm");
      agree(timers[0].timerId!==alarm.timerId,"Re-entry kept the previous timer generation");
      const events=await run.pumpAt(quietAt);
      agree(!events.length && same(active(run),timers) && same(run.state(),state),
        "An early pump changed the replacement alarm or state");
      result.quietAt=quietAt;
    }
    if (pumpAt!==undefined) {
      requireThat(commands.length===1 && !commands[0].readonly && !timers.length &&
        same(step.frame.pending,commands),"Need one isolated write");
      const pump=await pumpIssue(run,commands[0],{atMs:pumpAt});
      requireThat(pump,"Isolated pump unavailable");
      agree(!pump.disagreement,"SQLite changed the dispatch or expiry at the alarm");
      result.pump=pump;
    }
    return result;
  },{startMs:path[0].input.atMs});
}
