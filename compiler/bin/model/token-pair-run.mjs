// Rebuild the complete history, including earlier requests. A change
// to a check sent before the selected event may matter to the recipient.
import { ContractError } from "../../../runtime/src/index.ts";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, valid } from "./source-inputs.mjs";

function check(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

export async function replayPairSide(p,{seed,row},inputs,bounds,stats) {
  const path = [], anchor = inputs.length-1, answer = inputs[anchor].event;
  if (!anchor || inputs.length>bounds.steps || answer?.kind!==row.event || stats.replays>=bounds.replays) return;
  for (const [i,input] of structuredClone(inputs).entries()) {
    const prior = path.at(-1)?.frame;
    if (i===anchor && prior?.state.tag!==row.receivedIn) return;
    if (stats.decisions>=bounds.decisions || input.atMs>bounds.elapsedMs || !valid(p,input)) return;
    stats.decisions++;
    let step;
    try { step = decision(p,prior,input); }
    catch (e) {
      if (e instanceof ContractError) { stats.guarded++; return; }
      if (!fault(e)) throw e;
      stats.rejected++;
      return;
    }
    if (!step.frame || step.frame.waiting || step.steps.length!==1 || step.steps[0].deferred || step.steps[0].ignored) return;
    path.push({input,...step});
  }
  const target = c=>c.kind===row.operation && c.attemptId===seed.write.attemptId;
  if (!path[anchor].queued[0].some(target) || !path[anchor].frame.pending.some(target)) return;
  const actual = [], machine = observingInputs(p.machine,actual);
  stats.replays++;
  return scriptedRun({...p,machine},async run=>{
    const issued = [];
    for (const step of path) {
      await commitStep(run,step);
      checkCommands(run,issued,step);
      check(same(run.state(),step.frame.state),"A saved state changed during record comparison");
    }
    await run.claim([{kind:row.operation,attemptId:seed.write.attemptId,claimGen:1}]);
    const rows = checkCommands(run,issued,{queued:[]});
    const write = run.calls.find(target);
    const request = answer.attemptId && run.calls.find(c=>c.attemptId===answer.attemptId);
    check(write && rows.find(target)?.status==="Dispatched" && same(actual,inputs),
      "Different inputs or handoff during record comparison");
    requireThat(row.request ? request?.kind===row.request && answer.claimGen===1 : !request,"Different triggering request");
    return {inputs,anchor,...(request && {request}),answer,write,others:run.calls.filter(c=>c!==request && c!==write)};
  });
}
