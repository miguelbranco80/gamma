// Seek two queues of the same command with the same prefix. Only the
// caller clock changes. Then freeze each queue and vary worker timing.
import {limits} from "./claim-contrast-proof.mjs";
import {instant} from "./clock-contrast-replay.mjs";
import {directTrace,isolatedOutput} from "./direct-contrast-run.mjs";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {requireThat,same} from "./load.mjs";

export const issue=s=>({atMs:s.input.atMs,state:s.frame.state,command:s.queued[0][0]});
export const summary=path=>path.slice(0,-1).map(({input,frame})=>({input,state:frame.state}));
export const opening=(history,state)=>history.findLast((s,i)=>
  s.state.tag===state && history[i-1]?.state.tag!==state).input.atMs;
export const sameCommand=(a,b)=>same({...a,safeUntilMs:b.safeUntilMs},b);
export const expiry=({kind,attemptId},atMs)=>({atMs,event:{kind:kind+"::Expired",
  attemptId,claimGen:1,payload:{at:atMs}}});

export function schedules({savedMs,late}) {
  const cutoff=late.command.safeUntilMs;
  // The pause after claiming lasts exactly one tick. Compare it with
  // both a prompt call on the same lease and a later claim on a new one.
  const times=[...new Set([savedMs-1,savedMs,cutoff-1,cutoff])].sort((a,b)=>a-b);
  return [...[savedMs-1,savedMs].map(atMs=>({queue:"early",claimedAtMs:atMs,atMs})),
    ...times.map(atMs=>({queue:"late",claimedAtMs:atMs,atMs})),
    {queue:"late",claimedAtMs:cutoff-1,atMs:cutoff}];
}

function compare(early,late,savedMs,openedAtMs) {
  const a=early.command.safeUntilMs,b=late.command.safeUntilMs;
  if (a===b) return {from:"saved",shiftMs:b-savedMs};
  if (b-a===late.atMs-early.atMs) return {from:"queue",shiftMs:b-savedMs-(late.atMs-openedAtMs)};
}

export function* claimTrials(p,question,example,explored) {
  const {keys,state,event,line,operation}=question;
  const {inputs,prior,batch,decision}=example;
  if (!inputs?.[0]?.init || inputs.length<2 || inputs.length>limits.steps || prior?.tag!==state ||
      batch && (decision!==0 || batch.before.length || batch.order.length!==1)) return;
  const last=inputs.at(-1), prefix=inputs.slice(0,-1);
  if (!last.event?.eventId || last.event.kind!==event) return;
  const seed=directTrace(p,inputs,explored,{finalWrite:true});
  if (!seed) return;
  const history=summary(seed);
  check(same(history.at(-1).state,prior),"Different state before the caller");
  const openedAtMs=opening(history,state);
  const offsets=Object.fromEntries(keys.map(k=>[k,instant(prior,k)-openedAtMs])
    .filter(([,n])=>Number.isSafeInteger(n)));
  const floor=prefix.at(-1).atMs,end=inputs[0].atMs+limits.elapsedMs;
  if (!Number.isSafeInteger(end)) return;
  for (const key of keys) {
    const savedMs=instant(prior,key);
    if (!Number.isSafeInteger(savedMs) || floor>=savedMs-1 || savedMs>end) continue;
    const paths=[];
    const times=new Set([floor,savedMs-1,last.atMs,example.request.safeUntilMs-1,floor+1,
      floor+Math.floor((savedMs-floor)/2)]);
    for (const atMs of [...times].sort((a,b)=>a-b)) {
      if (!Number.isSafeInteger(atMs) || atMs<floor || atMs>=savedMs) continue;
      const path=directTrace(p,[...prefix,{...last,atMs}],explored,{finalWrite:true});
      const step=path?.at(-1), cmd=step?.queued[0][0];
      if (cmd?.kind!==operation || !Number.isSafeInteger(cmd.safeUntilMs) || cmd.safeUntilMs>end ||
          !isolatedOutput(step) || step.frame.timers.length) continue;
      check(same(history,summary(path)),"Changing the caller clock changed the earlier history");
      paths.push(path);
    }
    if (paths.length<2) continue;
    const early=issue(paths[0].at(-1)), late=issue(paths.at(-1).at(-1));
    if (!sameCommand(early.command,late.command)) continue;
    const law=compare(early,late,savedMs,openedAtMs);
    if (!law) continue;
    const run={history,input:last.event,openedAtMs,savedMs,early,late};
    const claim={state,event,line,operation,key,offsets,...law};
    yield {claim,run,paths:{early:paths[0],late:paths.at(-1)}};
  }
}

// Predict the resulting decision only to check it. No input created
// here is ever dispatched to SQLite. The runner must supply Expired.
export function planClaims(p,{run,paths},explored) {
  const jobs=schedules(run);
  requireThat(explored.stores+jobs.length<=limits.stores,"Claim replay budget");
  for (const job of jobs) {
    const {queue,atMs}=job, {command}=run[queue];
    if (atMs<command.safeUntilMs) continue;
    requireThat(explored.decisions<limits.decisions,"Decision budget");
    explored.decisions++;
    const next=decideEarly(p,paths[queue].at(-1).frame,expiry(command,atMs));
    requireThat(next?.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred &&
      !next.frame.pending.length && !next.frame.timers.length && !next.frame.deferred.length &&
      !next.observation.emits.length && !next.queued[0].length,"Complex continuation after expiry");
    job.next=next;
  }
  return jobs;
}
