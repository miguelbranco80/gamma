// Contrast two observed decisions for the same recorded write. Neither a
// missing search result nor an ordinary refusal witnesses owner loss.
import { methodOf,same } from "./load.mjs";

export function observedLoss(write,h,loss) {
  const {kind,attemptId,claimGen,atMs,boot} = write;
  const crash = loss==="UncertainCrash";
  const event = {kind:kind+"::"+loss,attemptId,claimGen,...(crash && {payload:{attemptId}})};
  const at = crash ? atMs : atMs+write.timeoutMs;
  const step = h?.steps?.[0];
  return h?.writeStatus==="Settled" && same(h.inputs?.[0],{atMs:at,event}) &&
    step?.phase==="Step" && step.event===event.kind && step.atMs===at && same(step.input?.event,event) &&
    !step.ignored && !step.deferred &&
    same(h.reboots,crash ? [{attemptId,kind,atMs:at,boot}] : []) &&
    same(h.records,[{method:methodOf(kind),payload:write.payload}]);
}

export function receiptActionLines(e) {
  const outcomes = e.writeOutcomes;
  const digest = outcomes?.program?.digest;
  const current = e.currentExecutions?.program?.digest;
  if (outcomes?.status!=="sampled" || !digest || (current && current!==digest)) return [];
  const lines = new Set();
  for (const [report,readLoss,stopLoss] of [
    [e.receiptPaths,"TimedOut","UncertainCrash"],
    [e.reopenedReceipts,"UncertainCrash","TimedOut"]
  ]) {
    if (report?.status!=="sampled" || report.program?.digest!==digest) continue;
    for (const {start,write,recovered} of report.samples) {
      const h = recovered.history, read = h.read, reply = h.inputs?.[1]?.event;
      if (write.readonly || write.boot!==1 || write.claimGen!==1 || !same(start.calls?.at(-1),write) ||
          !observedLoss(write,h,readLoss) || h.inputs.length!==2 || h.steps.length!==2 ||
          !read?.readonly || read.boot!==1+h.reboots.length || read.atMs!==h.inputs[0].atMs ||
          h.readStatus!=="Settled" || read.attemptId!==reply?.attemptId || read.claimGen!==reply?.claimGen ||
          read.kind!==reply?.kind?.split("::")[0] || !same(h.steps[1].input?.event,reply)) continue;
      for (const answer of outcomes.answers) {
        const {recorded,ending} = answer;
        if (answer.kind!=="answer" || !same(start,answer.start) || !same(write,answer.write) ||
            !observedLoss(write,recorded,stopLoss) || recorded.inputs.length!==1 || recorded.steps.length!==1 ||
            recorded.read || recorded.steps[0].state!==ending.tag) continue;
        const action = loss=>loss===readLoss ? "requested "+read.kind : "ended in "+ending.tag;
        lines.add("Same recorded "+write.kind+" in "+start.state.tag+" · timeout "+
          action("TimedOut")+" and reopening (UncertainCrash) "+action("UncertainCrash")+".");
      }
    }
  }
  return [...lines];
}
