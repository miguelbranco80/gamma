// Compare committed requests with independently observed starts and
// settled answers. Every outcome starts from its own prefix, even if two
// schedules happen to have equal payloads or reuse the same attempt ID.
import { observed } from "./invariant-samples.mjs";
import { requireThat, same } from "./load.mjs";
import { checkOriginal, recoveryRole } from "./outgoing-recovery.mjs";
import { checkBodies } from "./recovery-bodies.mjs";
import { validateSettlements } from "./recovery-settlements.mjs";
import { requestLimitAudit } from "./request-limit-audit.mjs";

export function recoveryRequestLimits(proof, recovery) {
  const p = proof?.requestLimits;
  if (proof?.status !== "proved" || p?.status !== "proved" || recovery?.status !== "sampled" || recovery.local) return;
  try {
    recoveryRole(proof,recovery);
    requireThat(p.proof.requires === p.history.digest,"Different request history certificate");
    const handlers = Map.groupBy(p.replyHandlers,h => h.from);
    // Ordinary caller payloads are not recorded on every handled step.
    // Runner-generated outcomes have no adapter answer to compare.
    const covered = f => f.event == null || f.event.includes("::") && !/::(UncertainCrash|Expired)$/.test(f.event);
    const rows = p.rows.map(r => ({ ...r,facts:r.facts.filter(covered) })).filter(r => r.facts.length);
    const audit = { status:"unobserved", before:0, after:0,
      skippedFacts:p.rows.flatMap(r => r.facts).filter(f => !covered(f)).length,
      scope:"Committed decisions issuing requests in one machine. Counts include repeated branches. Checks use the original arguments and settled adapter answers." };
    if (!rows.length) return audit;
    const required = Map.groupBy(rows.flatMap(r => r.facts).filter(f => f.event),f => f.event);
    for (const event of required.keys()) requireThat(p.replyHandlers.some(h => h.event === event),
      "Missing a handler for a required answer");
    validateSettlements(recovery);
    const bodies = checkBodies(recovery.cases);
    requireThat(bodies.status !== "disagreement" && same(bodies,recovery.bodies),"Incomplete recovery body comparisons");
    if (bodies.status !== "sampled") return audit;
    const stats = {}, evaluate = requestLimitAudit({ status:"proved",rows },observed,stats);
    function inspect(prefix, trace, args, position) {
      let { state, limitInputs } = prefix;
      for (const [stepIndex,t] of trace.entries()) {
        if (!t.phase) continue;
        requireThat((state === undefined) === (t.phase === "Init"), "Missing or repeated initialization");
        const handled = !t.deferred && handlers.get(state)?.some(h => h.event === t.event);
        if (handled) for (const f of required.get(t.event) ?? []) {
          requireThat(Number.isSafeInteger(observed({ input:t.answer },f.source)),"Missing numeric adapter answer");
        }
        const event = t.phase === "Init" ? null : { kind:t.event,payload:t.answer };
        const snapshot = { from:state ?? null, event, handled, requests:t.issued ?? [] };
        const previous = stats.requestLimits;
        const result = evaluate({ frame:{ context:args },init:args,snapshots:[snapshot] },{ limitInputs });
        if (result.miss) {
          audit.status = "disagreement";
          audit.firstMismatch = { ...position,stepIndex,...result.miss };
          return;
        }
        audit[position.outcomeIndex === undefined ? "before" : "after"] += stats.requestLimits - previous;
        state = t.state;
        limitInputs = result.limitInputs;
      }
      return { state,limitInputs };
    }
    for (const [caseIndex,c] of recovery.cases.entries()) {
      checkOriginal(recovery,c);
      const prefix = inspect({},c.prefix,c.args,{ caseIndex });
      if (!prefix) return audit;
      requireThat(prefix.state === c.saved.state.tag,"Different state before restart");
      for (const [outcomeIndex,o] of c.recovery.outcomes.entries()) {
        const end = inspect(prefix,o.trace,c.args,{ caseIndex,outcomeIndex });
        if (!end) return audit;
        requireThat(end.state === o.state.tag,"Different state after restart");
      }
    }
    if (audit.before + audit.after) audit.status = "sampled";
    return audit;
  } catch (error) {
    return { status:"unverified", error:error.message.slice(0,240) };
  }
}
