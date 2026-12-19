// A worker can wake late with an unclaimed request, or start a whole
// group immediately. The latter starts each sibling's timeout only once.
// These schedules are proposals. Only a fresh runner can report a failure.
import {ContractError} from "../../../runtime/src/index.ts";
import {advance} from "./decision-model.mjs";
import {answers} from "./recovery.mjs";
import {fault,valid} from "./source-inputs.mjs";

function choose(p,{now,pending,timers,context,waiting,deferred},job,gaps) {
  if (waiting || deferred.length || timers.length>1 || pending.length>8) return;
  const [timer]=timers;
  const fire=timer && Number.isSafeInteger(timer.due) && timer.due>=now ?
    {atMs:timer.due,event:{kind:timer.name,timerId:1,payload:{at:timer.due}}}:undefined;
  // A worker that has not claimed anything can wake at the timer. The
  // pump fires the timer before it claims any remaining requests.
  if (job.park || !pending.length || fire?.atMs===now) return fire;
  if (pending.some(c=>c.safeUntilMs!=null)) return;
  const due=c=>(job.sent.get(c.attemptId)??now)+c.timeoutMs;
  const cmd=pending.reduce((a,b)=>due(a)<=due(b)?a:b);
  const {kind,attemptId}=cmd;
  let reply;
  if (job.mode==="answer") {
    try {
      reply=answers(p,cmd,context,gaps).find(x=>x.tag!=="TimedOut");
    } catch (e) {
      if (!fault(e) && !(e instanceof ContractError)) throw e;
      return;
    }
  }
  const atMs=reply?now:due(cmd);
  if (fire && fire.atMs<=atMs) return fire;
  if (!Number.isSafeInteger(atMs) || atMs<now) return;
  if (!job.sent.has(attemptId))
    for (const c of pending) if (!job.sent.has(c.attemptId)) job.sent.set(c.attemptId,now);
  return {atMs,event:{kind:kind+"::"+(reply?.tag??"TimedOut"),attemptId,claimGen:1,
    ...reply?.value!==undefined?{payload:reply.value}:{}}};
}

export async function mixedDeadlines(p,goals,seeds,confirm,report,gaps) {
  if (!seeds.length) return;
  const {bounds,explored,deadlines}=report;
  const jobs=[];
  for (const mode of ["late","timeout","answer"]) for (const {frame,path} of seeds) {
    if (mode==="late" && !frame.timers.length) continue;
    jobs.push({frame,path:[...path],mode,park:mode==="late",sent:new Map()});
  }
  const stats=report.competing={schedules:jobs.length,decisions:0,replays:0,guarded:0,
    scope:"Selected late pumps, prompt claims with timeouts and immediate simulated answers. The clock and siblings share the actual SQLite pump."};
  // Round robin prevents an endless retry from starving the other cases.
  while (jobs.length) {
    if (explored.decisions+deadlines.decisions+stats.decisions>=bounds.decisions ||
        explored.replays+deadlines.replays+stats.replays>=bounds.replays) {
      gaps.add("competing deadline budget");return;
    }
    const job=jobs.shift(),{frame,path,mode}=job;
    const input=choose(p,frame,job,gaps);
    if (!input || !valid(p,input)) continue;
    stats.decisions++;
    try {
      const result=advance(p,frame,input,undefined,()=>{});
      if (!result.frame || result.observation.done) continue;
      path.push({input,next:result.frame.state.tag});
      job.frame=result.frame;
      job.park=false;
      // A timer pump also claims new requests *after* committing it.
      if (input.event.timerId) for (const c of job.frame.pending)
        if (!job.sent.has(c.attemptId)) job.sent.set(c.attemptId,input.atMs);
      jobs.push(job);
    } catch (error) {
      if (error instanceof ContractError) {stats.guarded++;continue;}
      if (!fault(error)) throw error;
      const target=goals.find(g=>g.from===frame.state.tag && g.event===input.event.kind);
      if (!target) continue;
      stats.replays++;
      path.push({input});
      const failure=await confirm(p,path,{name:error.name,message:error.message});
      if (!failure) {gaps.add("unconfirmed competing deadline");continue;}
      report.firstFailure={...failure,target,replayed:true,search:"competing",schedule:mode};
      return;
    }
  }
}
