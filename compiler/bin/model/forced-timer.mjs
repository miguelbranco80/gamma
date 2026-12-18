// Jump directly to the next due time on one quiet run. A day costs
// the same as a millisecond. Never choose between competing requests,
// synthesize caller values after launch or assume a write reached a peer.
import {ContractError} from "../../../runtime/src/index.ts";
import {advance,starts} from "./decision-model.mjs";
import {fault,valid} from "./source-inputs.mjs";

function next(frame) {
  const {now,pending,timers,deferred,waiting}=frame;
  if (deferred.length || waiting || pending.length+timers.length!==1) return;
  if (timers.length) {
    const [{name,due}]=timers;
    if (Number.isSafeInteger(due) && due>now)
      return {atMs:due,event:{kind:name,timerId:1,payload:{at:due}}};
    return;
  }
  // The read may also answer. This is just one legal schedule, with
  // immediate handoff, no intervening restart and no timely response.
  const [cmd]=pending,atMs=now+cmd.timeoutMs;
  if (cmd.readonly && cmd.safeUntilMs==null && Number.isSafeInteger(atMs) && atMs>now)
    return {atMs,event:{kind:cmd.kind+"::TimedOut",attemptId:cmd.attemptId,claimGen:1}};
}

export async function followDeadlines(plan,open,load,confirm,report,gaps) {
  // A declared caller need never send its event on this particular run.
  // A successful alternative via that caller can coexist with this failure.
  // Some open arithmetic sites require a larger attempt number than
  // a fresh store can allocate. Replaying idle clocks cannot supply it.
  const goals=open.filter(site=>site.outsideStore!=="attempt-id" &&
    (site.event?.endsWith("::TimedOut") || plan.timers.some(t=>t.state===site.from && t.event===site.event)));
  if (!goals.length) return;
  const p=await load();
  const {bounds,explored}=report;
  const stats=report.deadlines={starts:0,decisions:0,replays:0,guarded:0,
    scope:"No caller events after launch. A single timer at its due time or a single unanswered read at timeout. Uses remaining decision and replay slots, without a calendar horizon."};
  for (const start of starts([p],{arguments:bounds.values})) {
    const path=[];
    let frame,input=start;
    stats.starts++;
    while (input) {
      if (explored.decisions+stats.decisions>=bounds.decisions ||
          explored.replays+stats.replays>=bounds.replays) {
        gaps.add("deadline execution budget");return;
      }
      if (!valid(p,input)) break;
      stats.decisions++;
      try {
        // A view can fail after a successful commit. Ignore reads here.
        const result=advance(p,frame,input,undefined,()=>{});
        frame=result.frame;
        if (!frame || result.observation.done) break;
        path.push({input,next:frame.state.tag});
        input=next(frame);
      } catch (error) {
        if (error instanceof ContractError) {stats.guarded++;break;}
        if (!fault(error)) throw error;
        const target=goals.find(g=>g.from===frame?.state.tag && g.event===input.event?.kind);
        if (!target) break;
        path.push({input});
        stats.replays++;
        const failure=await confirm(p,path,{name:error.name,message:error.message});
        if (failure) {
          report.firstFailure={...failure,target,replayed:true,search:"deadlines",trace:path.map(s=>s.input)};
          return;
        }
        gaps.add("unconfirmed deadline");break;
      }
    }
  }
}
