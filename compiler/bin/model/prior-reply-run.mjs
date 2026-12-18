// A local refusal requires a real, committed caller result. Vary the
// simulated remote answer only. The Writer runs normally in SQLite,
// with a test verifier accepting exact echoes on the assigned subjects.
import {ContractError} from "../../../runtime/src/index.ts";
import {batchPlan} from "./batch-plan.mjs";
import {same} from "./load.mjs";
import {ordinary} from "./recurrence-store.mjs";
import {Unsupported} from "./recovery.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {limits,rebuild,options} from "./reply-local-plans.mjs";
import {replayLocalDeliveries} from "./reply-local-store.mjs";
import {fault} from "./source-inputs.mjs";

export async function exerciseLocalReplies(compiler,pair,p,jobs,report,{validateReply,deadline}) {
  const seed=await batchPlan(p), fresh=await ordinary(compiler,pair);
  const stats=report.probes={limits,stores:0,trials:0};
  const result=(job,e)=>({
    context:job.row.role==="writer"?{batch:e.batch}:e.context,
    request:e.subject,result:{tag:job.row.reply,value:e.input.event.payload},
  });
  function inspect(job,e) {
    const {row,prior}=job;
    const tuple=result(job,e);
    if (!validateReply(prior,row,{...tuple,result:undefined}).accepted) return;
    return validateReply(prior,row,tuple);
  }

  async function run(plan) {
    const examples=await replayLocalDeliveries(fresh,plan);
    stats.stores++;
    for (const e of examples) for (const job of jobs) {
      const {row}=job, prior=inspect(job,e);
      if (!prior) continue;
      const protocol=(row.role==="writer"?fresh.writer:fresh).machine.protocol;
      if (!validateReply(protocol,row,result(job,e)).accepted || e.writer.digest!==fresh.writer.info.digest ||
          !same(e.answeredAfter,[true,e.slot===1])) throw new RequestMismatch("Different committed local reply");
      if (row.status==="refused" || row.example && prior.accepted) continue;
      row.example={...e,prior};
      if (!prior.accepted) {
        if (row.local?.proof || !row.boundary.weaker) throw new RequestMismatch("Earlier predicate refused a proved reply");
        row.status="refused";
      } else if (row.local?.proof) {
        row.status="committed";
        row.from=row.local.proof;
      } else if (row.from) row.status="implied";
    }
  }

  await run(seed);
  for (const [slot,caller] of seed.callers.entries()) for (const [kind,value] of options(caller.answer)) {
    if (!jobs.some(j=>j.row.status==="open")) return;
    if (stats.trials>=limits.trials || stats.stores>=limits.stores || performance.now()>=deadline) {
      stats.gap="Reply proposal budget exhausted";return;
    }
    stats.trials++;
    const proposal=structuredClone(seed);
    proposal.steps.find(s=>s.slot===slot).reply.value=value;
    let plan;
    try {plan=rebuild(p,proposal);}
    catch (e) {
      if (fault(e) || e instanceof ContractError || e instanceof Unsupported) continue;
      throw e;
    }
    if (!plan) continue;
    const c=plan.callers[slot];
    const input={event:{payload:c.answer}};
    const preview={batch:plan.batch,context:c.frame.context,subject:c.wait.subject,input};
    if (!jobs.some(j=>j.row.status==="open" && inspect(j,preview)?.accepted===false)) continue;
    await run(plan);
    stats.change={slot,kind};
  }
}

import {guardEvidence} from "./guard-evidence.mjs";
import {guardHistories} from "./guard-history.mjs";
import {guardProvenance} from "./guard-provenance.mjs";

// Use the current release as the producer of the pending request.
// A copied checkpoint can be unavailable to an older schema. Absence
// of a matching history never upgrades a model to a concrete failure.
export async function remoteReplies(compiler,files,p,jobs,report,{peer,deadline,validateReply}) {
  if (performance.now()>=deadline) {report.remoteGap="Reply replay budget exhausted";return;}
  const reversed=[files[1],files[0]];
  const comparison=await guardEvidence(compiler,reversed,{digests:[...report.digests].reverse()});
  if (comparison.status==="disagreement") throw new RequestMismatch("Inconsistent reply comparison");
  if (comparison.status!=="loss") {report.remoteGap="No reverse exchange history";return;}
  const provenance=guardProvenance(compiler,reversed,comparison);
  const histories=await guardHistories(compiler,reversed,comparison,provenance,{peer});
  if (histories.local) {
    if (report.local && !same(report.local,histories.local)) throw new RequestMismatch("Different reply peers");
    report.local=histories.local;
  }
  report.remote={bounds:histories.bounds,gaps:histories.gaps,...histories.error && {error:histories.error}};
  for (const {row,prior} of jobs) for (const w of histories.witnesses) {
    if (!w.replayed || w.phase!=="reply" || w.reply!==row.reply || w.operation!==row.operation ||
        !w.before.accepted || w.before.status!=="Settled" || w.after.accepted) continue;
    const {context,command,event,queue,prefix}=w;
    const tuple={context,request:command.payload,result:{tag:row.reply,value:event.payload},queue};
    const rejected=validateReply(prior,row,tuple);
    if (rejected.accepted || !validateReply(prior,row,{...tuple,result:undefined}).accepted) continue;
    if (!validateReply(p.machine.protocol,row,tuple).accepted)
      throw new RequestMismatch("Current protocol rejected a committed reply");
    row.example={context,command,event,prefix,...queue && {queue},current:w.before,prior:rejected,replayed:true};
    row.status="refused";
    break;
  }
}
