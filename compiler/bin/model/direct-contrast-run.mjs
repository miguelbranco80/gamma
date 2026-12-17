// Direct histories can contain earlier reads. If the final step
// queues one isolated write, require its actual handoff in SQLite.
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {requireThat,same} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,valid} from "./source-inputs.mjs";
import {handoff} from "./write-observer.mjs";

export function directTrace(p,inputs,explored,{finalWrite=false,onState}={}) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    const prior=path.at(-1), event=input.event;
    if (prior?.observation.done || input.claimAtMs!==undefined || event?.timerId ||
      event && /::(TimedOut|Expired|UncertainCrash)$/.test(event.kind) ||
      !Number.isSafeInteger(input.atMs) || input.atMs<(prior?.frame.now??0) || !valid(p,input)) return;
    requireThat(explored.decisions<bounds.decisions,"Decision budget");
    explored.decisions++;
    let s;
    try { s=decideEarly(p,prior?.frame,input); }
    catch (err) {
      if (fault(err) || err instanceof ContractError) return;
      throw err;
    }
    const last=path.length===inputs.length-1;
    if (s?.steps.length!==1 || s.steps[0].ignored || s.steps[0].deferred ||
        s.frame.deferred.length || s.observation.emits.length ||
        (s.queued[0].some(c=>!c.readonly) && !(finalWrite && last))) return;
    onState?.(s.frame.state);
    path.push(s);
  }
  return path;
}

export function isolatedOutput({frame,queued:[commands]}) {
  if (commands.length>1 || !same(frame.pending,commands)) return false;
  const [c]=commands;
  return !c || !c.readonly && frame.timers.every(t=>t.due>frame.now) &&
    (c.safeUntilMs==null || c.safeUntilMs>frame.now);
}

export async function replayDirect(p,path,explored) {
  requireThat(explored.stores<bounds.stores && isolatedOutput(path.at(-1)),"Expected a bounded, isolated outcome");
  explored.stores++;
  const inputs=[], machine=observingInputs(p.machine,inputs);
  const {frame,queued,observation}=path.at(-1), [cmd]=queued[0];
  const {calls,commits}=await replayEarly({...p,machine},path,undefined,{
    startMs:path[0].input.atMs,after:cmd && (async run=>{
      try { await handoff(run,cmd,frame.now,1); }
      catch (err) {throw new RequestMismatch(err.message);}
    })});
  check(same(inputs,commits.map(c=>c.input)),"Different committed inputs");
  return {inputs,calls,done:observation.done,state:commits.at(-1).state};
}
