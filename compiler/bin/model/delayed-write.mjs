// The adapter has received the claim but the recipient has not committed
// it. Use the checkpoint left by the killed worker as a one-message channel.
// Deliver only at a leaf, after saving the original exploration result.
import { methodOf, requireThat, same } from "./load.mjs";

export function holdOriginal(restart, peer, machineDigest) {
  if (restart?.cut !== "before-write" || restart.saved.work.length !== 1) return;
  const { claim } = restart, [job] = restart.saved.work;
  if (claim.readonly !== false || job.status !== "Dispatched" || job.kind !== claim.kind ||
      job.attemptId !== claim.attemptId || job.claimGen !== claim.claimGen || !same(job.payload, claim.payload)) return;
  const method = methodOf(claim.kind), service = method.split(".")[0];
  const belongs = name => name.split(".")[0] === service;
  const records = () => peer.records().filter(r => belongs(r.kind));
  if (restart.saved.writes.some(r => belongs(r.kind))) return;

  let read;
  function observe(request, reply, index) {
    // We never infer what a tag means. Limit this experiment to ordinary
    // payload-free read answers, with no invented receipt or timed-out read.
    if (!read && request.readonly && belongs(request.kind) && reply.tag !== "TimedOut" && reply.value === undefined)
      read = { index, records: records() };
  }

  function finish(outcome) {
    if (!read || !["terminal", "waiting"].includes(outcome.reason) || outcome.work.length) return;
    const { trace } = outcome;
    const [loss, ask, answer, ...tail] = trace.filter(t => t.event || t.send);
    if (loss?.event !== claim.kind + "::UncertainCrash" || loss.deferred !== false ||
        !ask?.send || ask !== trace[read.index] || !(ask.attemptId > claim.attemptId) ||
        answer?.event !== ask.send + "::" + ask.reply.tag || answer.deferred !== false) return;
    // A timer may intervene. No second inquiry, unrelated operation or
    // concurrent write can explain the recorded change in the service log.
    const sends = tail.filter(t => t.send);
    const [next] = sends;
    if (!next && outcome.reason !== "terminal") return;
    if (sends.length > 1 || (next && (next.readonly !== false || methodOf(next.send) !== method ||
        !(next.attemptId > ask.attemptId)))) return;
    if (next && !tail.slice(tail.indexOf(next) + 1).some(t =>
      t.event === next.send + "::" + next.reply.tag && t.deferred === false)) return;

    const row = payload => ({ kind: method, payload, ordinary: 1, idempotent: 1 });
    const before = next ? [row(next.payload)] : [];
    const repeated = !!next && same(next.payload, claim.payload);
    const expected = repeated ? [{ ...row(claim.payload), ordinary: 2 }] : [...before, row(claim.payload)];
    requireThat(!read.records.length && same(records(), before), "Unexpected records before delayed delivery");
    const digest = machineDigest();
    const duplicate = peer.accept(claim);
    const after = records();
    requireThat(duplicate === repeated && same(after, expected), "Delayed original was lost, copied or changed");
    requireThat(digest === machineDigest(), "A delayed recipient commit changed Gamma's rows");
    return { service, readStep: read.index, answerStep: trace.indexOf(answer),
      nextWriteStep: next ? trace.indexOf(next) : null, recordsAtRead: read.records, recordsAfterArrival: after };
  }
  return { observe, finish };
}

export function printDelayed(report, limit) {
  const choices = [];
  for (const c of report.cases) {
    for (const o of c.recovery.outcomes) {
      const d = o.delayedOriginal;
      if (d) choices.push({ c, o, d });
    }
  }
  if (!choices.length) return;
  const shown = new Set();
  // Prefer an actual second request and the shortest example per method.
  choices.sort((a, b) => Number(a.d.nextWriteStep === null) - Number(b.d.nextWriteStep === null)
    || a.o.trace.length - b.o.trace.length);
  for (const { c, o, d } of choices) {
    if (shown.has(methodOf(c.kind))) continue;
    shown.add(methodOf(c.kind));
    const next = d.nextWriteStep === null ? null : o.trace[d.nextWriteStep];
    const path = o.trace.slice(d.answerStep).flatMap(s => {
      if (s.event) return [s.event];
      if (s === next) return [next.send + " #" + next.attemptId +
        (same(next.payload, c.interrupted.payload) ? " (same payload)" : " (different payload)")];
      return [];
    });
    const count = key => d.recordsAfterArrival.reduce((n, row) => n + row[key], 0);
    const before = Number(!!next);
    const view = Object.values(o.views).at(-1);
    const result = typeof view === "string" && view.length <= 55 ? JSON.stringify(view) : o.state.tag;
    console.log("  Kept", c.kind, "#" + c.interrupted.attemptId, "in transit through restart. Empty", d.service, "log at the read.");
    console.log("    With simulated replies ·", path.join(" → "), "→", result,
      o.reason === "terminal" ? "(finished)" : "(waiting)");
    console.log("    Original arrives once · ordinary records", before, "→", count("ordinary") +
      ", exact deduplication", before, "→", count("idempotent"));
    if (shown.size >= limit) break;
  }
}
