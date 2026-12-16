// Bind a handled answer to its actual request in the recovery trace.
// Branches of a cold image never share subsequent calls or state changes.
import { sameValue } from "../../../runtime/src/index.ts";
import { needsPeer,observeAnswer } from "./answer-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { recoveryRole } from "./outgoing-recovery.mjs";
import { validateSettlements } from "./recovery-settlements.mjs";
import { checkBodies } from "./recovery-bodies.mjs";

function branch(prefix) {
  return {states:new Map(prefix?.states),claims:new Map(prefix?.claims)};
}
const key = (id,t)=>JSON.stringify([id,t?.attemptId,t?.claimGen]);

export function recoveredAnswers(source,recovery) {
  if (!source?.rows || source.status==="unverified" || source.disagreement || recovery?.status!=="sampled") return;
  // A malformed branch invalidates the extra examples from this report.
  // Preserve the independent one-boot trials in that case.
  const result = structuredClone(source);
  const audit = source.recovery = {status:"unobserved",before:0,after:0,compared:0,skipped:0};
  try {
    audit.role = recoveryRole(result,recovery);
    validateSettlements(recovery);
    const bodies = checkBodies(recovery.cases);
    requireThat(bodies.status==="sampled" && same(bodies,recovery.bodies),"Incomplete recovery body comparisons");
    const events = Map.groupBy(result.rows,r=>r.event);
    function inspect({states,claims},steps,position) {
      for (const [stepIndex,t] of steps.entries()) {
        if (recovery.local && t.machine!==recovery.program) continue;
        const id = t.instanceId??"sample";
        if (t.send) claims.set(key(id,t),t);
        if (!t.phase) continue;
        const from = states.get(id);
        states.set(id,t.state);
        if (t.phase!=="Step" || t.deferred || !events.has(t.event)) continue;
        const row = events.get(t.event).find(r=>r.state===from && r.to===t.state);
        if (!row) { audit.skipped++; continue; }
        const claim = key(id,t.replyTo), c = claims.get(claim);
        requireThat(c && c.send===row.operation && c.send+"::"+c.reply?.tag===t.event &&
          Number.isSafeInteger(c.claimGen) && Object.hasOwn(t,"answer") && sameValue(c.reply.value,t.answer),
          "Handler and recorded adapter reply disagree");
        claims.delete(claim);
        const call = {instanceId:id,attemptId:c.attemptId,claimGen:c.claimGen,kind:c.send,payload:c.payload,
          readonly:c.readonly,timeoutMs:c.timeoutMs,safeUntilMs:c.safeUntilMs,atMs:c.atMs};
        observeAnswer(result,row,{recovery:{...position,stepIndex},call,answer:t.answer});
        audit[position.outcomeIndex===undefined?"before":"after"]++;
        audit.compared+=row.fields.length;
        if (result.disagreement) return;
      }
    }
    for (const [caseIndex,c] of recovery.cases.entries()) {
      const prefix = branch();
      inspect(prefix,c.prefix,{caseIndex});
      for (const [outcomeIndex,o] of c.recovery.outcomes.entries()) {
        if (result.disagreement) break;
        inspect(branch(prefix),o.trace,{caseIndex,outcomeIndex});
      }
      if (result.disagreement) break;
    }
    if (result.disagreement) audit.status = result.status = "disagreement";
    else if (audit.compared) {
      result.status = "analyzed";
      audit.status = "sampled";
      result.gaps = result.gaps.filter(g=>g!==needsPeer);
    }
    Object.assign(source,result,{recovery:audit});
  } catch (error) {
    audit.status = "unverified";
    audit.error = error.message.slice(0,200);
  }
  return audit;
}
