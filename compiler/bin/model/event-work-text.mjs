import {checkedRules} from "./event-replay.mjs";

// These are consequences for a particular branch of a checked rule.
// A sample witnesses work at risk, never a universal inventory on entry.
export function workLines(claim,cell,examples) {
  const sample=examples.find(x=>x.index===cell.index && x.work);
  const lines=[];
  if (cell.entered && cell.to===claim.state && !claim.taskStop)
    lines.push("Re-entry cancels any previous active timers and outstanding requests, even in the same state.");
  if (!sample) return lines;
  const {requests,timers,held}=sample.work;
  const old=requests.map(r=>r.operation+" #"+r.attemptId).concat(timers.map(t=>t.name+" timer #"+t.id));
  if (old.length) {
    const both=held?" before and after dispatch":"";
    const queued=sample.request?" Queued "+sample.request.kind+" #"+sample.request.attemptId+".":"";
    lines.push("SQLite · "+(cell.entered?"cancelled ":"kept ")+old.join(", ")+both+"."+queued);
  }
  if (held?.ignoredReply) lines.push("The later "+held.ignoredReply.event.kind+" reply to #"+held.attemptId+" had no effect here.");
  if (held?.settled) {
    const {input,decisions,state}=held.settled;
    lines.push(input.event.kind+" on #"+held.attemptId+" → "+
      (decisions[0].ignored?"ignored in ":"")+state.tag+".");
  }
  if (requests.some(r=>!r.readonly && r.status==="Cancelled"))
    lines.push("Local cancellation cannot undo a write at the service.");
  return lines;
}

export function lostRequestLine(e,digest) {
  if (!digest || e.currentExecutions?.program?.digest!==digest) return;
  for (const {claim,examples} of checkedRules(e.eventRules,digest,{direct:true})) {
    for (const x of examples) {
      const work=x.work, held=work?.held;
      if (held?.status!=="Cancelled" || x.state.tag!==claim.state || x.request || x.timers.length) continue;
      const [prior]=work.requests;
      const late=held.ignoredReply?.event.kind.split("::").at(-1);
      return "SQLite · "+claim.event+" in "+claim.state+" cancelled "+prior.operation+" without replacing it."+
        (late?" Its "+late+" reply had no effect.":"");
    }
  }
}
