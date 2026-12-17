// Reuse caller examples only to suggest inputs. Rebuild the inventory and
// move the identical final caller just before the step that queued a write.
import {checkedActions} from "./caller-action-run.mjs";
import {callerTable} from "./caller-actions.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {decideEarly} from "./early-input-run.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {valid} from "./source-inputs.mjs";
import {replayStop} from "./stop-contrast-replay.mjs";
import {terminal} from "./write-observer.mjs";

const bounds={steps:12,examples:8,elapsedMs:86400000};
const stamp=({digest,rows})=>hash(JSON.stringify([digest,rows]));

function candidates(claim,samples) {
  const stops=claim.rows.filter(r=>r.kind==="stop");
  const early=stops.filter(r=>claim.noPriorWrites.includes(r.state));
  return samples.filter(s=>{
    const row=claim.rows[s.cell];
    return row?.kind==="stop" && !claim.noPriorWrites.includes(row.state) && s.writes.length===1 &&
      early.some(r=>r.event===row.event && r.to===row.to);
  });
}

function decide(p,previous,input) {
  requireThat(!previous?.observation.done && Number.isSafeInteger(input.atMs) &&
    input.atMs>=(previous?.frame.now??0) && input.claimAtMs===undefined && valid(p,input),"Invalid step");
  const step=decideEarly(p,previous?.frame,structuredClone(input));
  requireThat(step && step.steps.length===1 && !step.steps[0].deferred && !step.steps[0].ignored &&
    !step.observation.emits.length && !step.frame.deferred.length,"Refused input or complex step");
  return step;
}

function propose(p,table,inputs) {
  const caller=inputs.at(-1);
  requireThat(inputs[0]?.init && inputs.length<=bounds.steps && caller.atMs-inputs[0].atMs<=bounds.elapsedMs &&
    caller.event?.eventId && table.callers.includes(caller.event.kind),"Need a short history ending in a caller");
  const path=[];
  for (const input of inputs) path.push(decide(p,path.at(-1),input));
  const writes=path.flatMap((s,i)=>s.queued[0].filter(c=>!c.readonly).map(c=>({i,c})));
  requireThat(writes.length===1,"Need one write");
  const [{i,c}]=writes, trigger=path[i], last=path.at(-1);
  requireThat(i>0 && i<path.length-1 && same(trigger.frame.pending,[c]) &&
    (c.safeUntilMs==null || c.safeUntilMs>trigger.input.atMs) && !trigger.frame.timers.length,
    "Need an isolated write that can be handed off immediately");
  const prior=path.slice(0,i), early=decide(p,prior.at(-1),caller);
  requireThat(!prior.some(s=>s.input.event?.timerId) &&
    !path.slice(0,i+1).some(s=>/::(UncertainCrash|Expired)$/.test(s.input.event?.kind)),
    "Earlier alarm, restart or expiry");
  const stop=s=>table.rows.find(r=>r.kind==="stop" && r.event===caller.event.kind && r.state===s.frame.state.tag);
  const before=stop(prior.at(-1)), after=stop(path.at(-2));
  requireThat(before && after && table.noPriorWrites.includes(before.state) && !table.noPriorWrites.includes(after.state) &&
    before.to===after.to && before.to===early.frame.state.tag && after.to===last.frame.state.tag,
    "Need the same stop before the write and after handoff");
  const ending=terminal(p,early.frame.state);
  if (!same(ending,terminal(p,last.frame.state))) return;
  const middle=path.slice(i+1,-1), [lost]=middle;
  if (lost) {
    const [read]=lost.frame.pending;
    requireThat(middle.length===1 && lost.input.event.kind===c.kind+"::TimedOut" &&
      lost.input.event.attemptId===c.attemptId && lost.input.event.claimGen===1 &&
      lost.input.atMs===trigger.input.atMs+c.timeoutMs && read?.readonly && lost.frame.pending.length===1 &&
      !lost.frame.timers.length && (read.safeUntilMs==null || read.safeUntilMs>lost.input.atMs),
      "Only one timeout followed by one live read is supported");
  }
  return {prior,trigger,early,last,lost,before,after,ending,command:c};
}

export async function stopContrast(compiler,file,digest,e) {
  const actions=e?.callerActions, claim=checkedActions(actions,digest);
  if (!claim) return;
  const hints=candidates(claim,actions.samples);
  if (!hints.length) return;
  const rows=[], gaps=new Set(), explored={examples:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Fresh SQLite examples with the same start, caller input and simulated time. A separate test recipient records the handoff once or stays empty.",
    limits:"One write and at most one follow-up read. Other histories remain open. No claim about a real service or the meaning of a stop."};
  try {
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest,"Changed program");
    const table=callerTable(inductionPlan(compiler,file,digest),p);
    const plain=claim.rows.map(({read,...row})=>row);
    requireThat(same(plain,table.rows) && same(claim.noPriorWrites,table.noPriorWrites),"Changed caller inventory");
    const fresh=await enforcedProgram(compiler,file,p);
    for (const hint of hints) {
      if (explored.examples===bounds.examples) {gaps.add("Example budget");break;}
      explored.examples++;
      try {
        const trial=propose(p,table,hint.inputs);
        if (trial) rows.push(await replayStop(fresh,trial,explored));
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    report.status=rows.length?"sampled":"open";
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return {...report,gaps:[...gaps]};
}

export function checkedStopContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled" || report.evidence!==stamp(report)) return [];
  return report.rows;
}
