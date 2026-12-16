// A simulated recipient committed a write before process death. Match
// by the concrete issued attempt, the abandoned dispatch generation and
// the decision that queued each later send. Never splice traces, count a
// reclaimed read as a new request or attribute an already queued sibling.
import { requireThat, same } from "./load.mjs";
import { recoveryRole } from "./outgoing-recovery.mjs";
import { checkBodies } from "./recovery-bodies.mjs";

function at(body,name) {
  const value = name.split(".").reduce((x,k) => x != null && Object.hasOwn(x,k) ? x[k] : undefined,body);
  requireThat(["string","boolean","number"].includes(typeof value), "Missing scalar request field " + name);
  return value;
}

function compare(row, first, next, beforeReply) {
  const bodyChanged = row.kind === "write" ? !same(first,next) : undefined;
  const unmatched = [];
  for (const field of row.fields) {
    const value = at(next,field.name);
    for (const link of [...field.equal,...(beforeReply ? field.beforeReply ?? [] : [])]) {
      const prior = at(first,link.from);
      if (!same(prior,value)) return {contradiction:{field:field.name,...link,prior,value}};
    }
    // For a read there is no presumed correspondence between names.
    // Ask only about the value and explicitly list the alternatives.
    const prior = row.original.filter(f => f.type === field.type && (row.kind === "read" || f.name === field.name))
      .map(f => ({name:f.name,value:at(first,f.name)}));
    if (prior.length && prior.every(p => !same(p.value,value))) unmatched.push({field:field.name,value,prior});
  }
  return {bodyChanged, unmatched};
}

export function observeLoss(result,recovery) {
  const role = recoveryRole(result,recovery);
  const checked = checkBodies(recovery.cases);
  requireThat(checked.status === "sampled" && same(checked,recovery.bodies), "Incomplete recovery body comparisons");
  const samples = result.samples = {role, observations:0, skippedConcurrent:[],
    concurrent:{observations:0,matchedCases:[],cancelled:[]}, limits:
    "Cold restarts after one simulated write commit. Counts include shared prefixes. Receipts are hypothetical. Order does not imply intent."};
  const isOwn = (t,c) => t.instanceId === c.instanceId && t.machine === c.machine;
  for (const [caseIndex,c] of recovery.cases.entries()) {
    if (c.cut !== "after-write" || (recovery.local && c.machine !== recovery.program)) continue;
    const rows = result.rows.filter(r => r.write === c.kind);
    if (!rows.length) continue;
    // Never count overlaps as isolated retries. The loss proof covers
    // *any* marked write. Match the exact lost claim, even if a sibling
    // received an earlier answer or retired the interrupted command.
    const concurrent = c.saved.work.length > 1;
    if (concurrent) samples.skippedConcurrent.push(caseIndex);
    const w = c.interrupted, send = c.prefix.at(-1);
    const claim = t => t?.attemptId === w.attemptId && t.claimGen === w.claimGen;
    const jobs = c.saved.work.filter(t => isOwn(t,c) && t.attemptId === w.attemptId);
    requireThat(jobs.length === 1,"Ambiguous interrupted write in recovery case " + (caseIndex+1));
    const [job] = jobs;
    requireThat(w.instanceId === (c.instanceId ?? "sample") && w.kind === c.kind && w.readonly === false &&
      job?.status === "Dispatched" && job.kind === w.kind && isOwn(job,c) && claim(job) && same(job.payload,w.payload) &&
      send?.send === w.kind && isOwn(send,c) && claim(send) && same(send.payload,w.payload),
      "Different interrupted write in recovery case " + (caseIndex+1));
    const original = c.prefix.findIndex(t => isOwn(t,c) && t.issued?.some(cmd =>
      cmd.kind === c.kind && cmd.attemptId === w.attemptId));
    requireThat(original >= 0, "Missing original issuance");
    const replied = t => isOwn(t,c) && t.event && !t.deferred && t.localReplies !== 0;
    const noReply = role === "writer" && !c.prefix.slice(original+1).some(replied);
    for (const [outcomeIndex,o] of c.recovery.outcomes.entries()) {
      const lossIndex = o.trace.findIndex(t => isOwn(t,c) && t.event === w.kind+"::UncertainCrash" &&
        t.phase === "Step" && t.deferred === false && claim(t.replyTo));
      if (concurrent) {
        const row = o.interruptedRow;
        const cancelled = row?.status === "Cancelled";
        requireThat(row?.instanceId === w.instanceId && claim(row) && row.kind === w.kind && row.readonly === false &&
          same(row.payload,w.payload) && (cancelled || row.status === "Settled"),
          "Different interrupted row for overlapping writes");
        const replies = o.trace.filter(t => isOwn(t,c) && claim(t.replyTo) && !t.deferred);
        requireThat(cancelled ? !replies.length : replies.length === 1 && lossIndex >= 0,
          "Cannot match the interrupted reply among overlapping requests");
        if (cancelled) {
          if (!samples.concurrent.cancelled.includes(caseIndex)) samples.concurrent.cancelled.push(caseIndex);
          continue;
        }
        if (!samples.concurrent.matchedCases.includes(caseIndex)) samples.concurrent.matchedCases.push(caseIndex);
      }
      if (lossIndex < 0) { samples.unmatchedLoss ??= {caseIndex,outcomeIndex}; continue; }
      const issued = new Map();
      for (const [stepIndex,t] of o.trace.entries()) {
        if (stepIndex < lossIndex || !isOwn(t,c)) continue;
        if (t.event && !t.deferred) for (const cmd of t.issued ?? []) issued.set(cmd.attemptId,stepIndex);
        if (!t.send || !issued.has(t.attemptId)) continue;
        const issueIndex = issued.get(t.attemptId);
        const beforeReply = noReply && !o.trace.slice(0,issueIndex+1).some(replied);
        requireThat(t.attemptId > w.attemptId && t.claimGen === 1, "Invalid post-loss attempt");
        for (const row of rows) {
          if (row.operation !== t.send || row.direct !== (issueIndex === lossIndex)) continue;
          requireThat((row.kind === "read") === t.readonly, "Post-loss request mode changed");
          const ref = {caseIndex,outcomeIndex,lossIndex,issueIndex,stepIndex,beforeReply};
          const check = compare(row,w.payload,t.payload,beforeReply);
          const bucket = concurrent ? samples.concurrent : samples;
          bucket.observations++;
          if (check.contradiction) {
            result.status = "disagreement";
            samples.contradiction = {...ref,...check.contradiction};
            return;
          }
          const key = concurrent ? "concurrentSample" : "sample";
          const prior = row[key];
          if (!prior || prior.unmatched.length < check.unmatched.length ||
              (!prior.bodyChanged && check.bodyChanged)) row[key] = {...ref,...check};
        }
      }
    }
  }
}
