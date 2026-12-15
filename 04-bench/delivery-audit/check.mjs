// Offline, one fresh instance, from creation to a quiet checkpoint.
// Compare three observations that can disagree even with the same states.
// Never include request contents or caller values in an error.
import { isDeepStrictEqual as same } from "node:util";

function requireFact(fact, message) {
  if (!fact) throw new Error(message);
}
const valid = n => Number.isSafeInteger(n) && n > 0;
function deadline(at, delay) {
  requireFact(Number.isSafeInteger(at) && Number.isSafeInteger(delay) && delay >= 0 &&
    Number.isSafeInteger(at + delay), "invalid time or duration");
  return at + delay;
}

function saved(row) {
  try { return JSON.parse(row.payload_json); }
  catch { throw new Error("invalid saved payload for attempt " + row.attempt_id); }
}

export function audit(report, history) {
  requireFact(report?.schema === 1 && report.status === "bounded" && report.inputCoverage?.states > 0 &&
    Array.isArray(report.projection?.timerDeclarations) && Array.isArray(report.requestWindows), "need a verified control report");
  const { instance, decisions, commits, calls, outbox, timers } = history;
  requireFact(typeof instance === "string" && instance && decisions.length && decisions.length === commits.length,
    "missing committed decisions");
  const limits = new Map();
  for (const w of report.requestWindows) {
    requireFact(w.status === "bounded" && valid(w.durationMs) && !limits.has(w.operation), "invalid window evidence");
    limits.set(w.operation, { duration: w.durationMs });
  }

  let activeTimer, timerIndex = 0, callIndex = 0, expired = 0;
  const jobs = new Map();
  function issue(cmd, now) {
    const id = cmd.attemptId;
    requireFact(valid(id) && !jobs.has(id), "duplicate attempt");
    requireFact(typeof cmd.readonly === "boolean" && valid(cmd.timeoutMs) && cmd.timeoutMs <= 2147483647 &&
      (cmd.safeUntilMs == null || Number.isSafeInteger(cmd.safeUntilMs)), "invalid command metadata");
    const limit = limits.get(cmd.kind);
    if (limit) {
      limit.due ??= deadline(now, limit.duration);
      requireFact(limit.due === cmd.safeUntilMs, "decision changed the first deadline on attempt " + id);
    }
    jobs.set(id, { cmd, issued: now, status: "Pending", generation: 0 });
  }

  function invoke(call, now) {
    const { claim, at, reply } = call;
    const id = claim.attemptId, job = jobs.get(id);
    requireFact(job?.status === "Pending" && claim.instanceId === instance && claim.claimGen === 1,
      "unexpected adapter call for attempt " + id);
    const cmd = job.cmd;
    requireFact(claim.kind === cmd.kind && same(claim.payload, cmd.payload) && claim.timeoutMs === cmd.timeoutMs &&
      claim.readonly === cmd.readonly && claim.safeUntilMs === (cmd.safeUntilMs ?? null),
      "adapter request differs from decision for attempt " + id);
    requireFact(Number.isSafeInteger(at) && now <= at && (cmd.safeUntilMs == null || at < cmd.safeUntilMs),
      "adapter call outside window for attempt " + id);
    requireFact(typeof reply?.tag === "string" && reply.tag !== "Expired", "missing or invalid adapter answer");
    job.status = "Dispatched";
    job.generation = 1;
    job.call = call;
  }

  function settle(event, now) {
    const id = event.attemptId, job = jobs.get(id);
    const [op, tag] = event.kind.split("::");
    requireFact(job && op === job.cmd.kind && tag && event.claimGen === 1 && now >= job.issued,
      "unexpected reply for attempt " + id);
    if (tag === "Expired") {
      requireFact(job.status === "Pending" && job.cmd.safeUntilMs != null && now >= job.cmd.safeUntilMs,
        "invalid expiry for attempt " + id);
      job.generation = 1;
      expired++;
    } else {
      requireFact(job.status === "Dispatched" && job.call.at <= now && job.call.reply.tag === tag &&
        same(event.payload, job.call.reply.value), "answer differs from adapter for attempt " + id);
    }
    job.status = "Settled";
  }

  function retire(status) {
    requireFact(activeTimer?.status === status, "stored timer status differs");
    activeTimer = undefined;
  }
  function arm(step) {
    const decls = report.projection.timerDeclarations.filter(d => d.state === step.state);
    requireFact(decls.length <= 1 && step.timers.length === decls.length, "timer count differs from declaration");
    for (const decl of decls) {
      const [timer] = step.timers;
      requireFact(!timer.absolute && timer.name === decl.event && timer.delayMs === decl.afterMs,
        "timer differs from declaration of " + decl.event);
      const row = timers[timerIndex++];
      requireFact(valid(row?.timer_id) && (timerIndex === 1 || row.timer_id > timers[timerIndex - 2].timer_id) &&
        row.name === decl.event && row.due_at_ms === deadline(step.now, decl.afterMs), "stored timer differs for " + decl.event);
      activeTimer = row;
    }
  }

  let last = -Infinity;
  for (const [i, step] of decisions.entries()) {
    const { event, now } = step, post = commits[i];
    requireFact(Number.isSafeInteger(now) && now >= last && now === post.now &&
      (i === 0 ? event === null && post.phase === "Init" && step.entered :
        event && ["Step", "Replay"].includes(post.phase)) &&
      (event?.kind ?? "Init") === post.event && step.state === post.state,
      "committed decision differs at step " + i);
    last = now;
    if (event?.timerId != null) {
      requireFact(activeTimer && event.timerId === activeTimer.timer_id && event.kind === activeTimer.name &&
        now >= activeTimer.due_at_ms, "timer fired early or out of order");
      retire("Fired");
    }
    if (event?.kind.includes("::") || event?.attemptId != null) settle(event, now);
    if (step.entered && activeTimer) retire("Cancelled");
    if (step.entered) arm(step);
    else requireFact(!step.timers.length, "timer reset on stay");
    for (const [id, job] of jobs) {
      if ((job.status === "Pending" || job.status === "Dispatched") && (step.entered || step.cancel.includes(id)))
        job.status = "Cancelled";
    }
    for (const cmd of step.commands) issue(cmd, now);
    const active = [...jobs.values()].filter(j => ["Pending", "Dispatched"].includes(j.status));
    requireFact(same([...new Set(active.map(j => j.cmd.kind))].sort(), post.active),
      "committed pending operations differ at step " + i);
    while (calls[callIndex]?.after === i + 1) {
      const call = calls[callIndex++];
      invoke(call, last);
      last = call.at;
    }
  }

  requireFact(callIndex === calls.length, "adapter calls outside the recorded decisions");
  requireFact(timerIndex === timers.length && (!activeTimer || activeTimer.status === "Active"), "extra or inactive timer");
  requireFact(jobs.size === outbox.length, "missing or extra saved commands");
  const matched = new Set();
  for (const row of outbox) {
    const id = row.attempt_id, job = jobs.get(id);
    requireFact(job && !matched.has(id), "unexpected saved attempt " + id);
    matched.add(id);
    const c = job.cmd;
    requireFact(row.kind === c.kind && row.readonly === Number(c.readonly) &&
      row.timeout_ms === c.timeoutMs && row.safe_until_ms === (c.safeUntilMs ?? null) &&
      same(saved(row), c.payload), "saved command differs for attempt " + id);
    requireFact(job.status !== "Dispatched" && row.status === job.status && row.claim_gen === job.generation,
      "unsettled or inconsistent delivery for attempt " + id);
  }
  return { steps: decisions.length, commands: jobs.size, calls: calls.length, timers: timerIndex, expired,
    observedWindows: [...limits].filter(([, limit]) => limit.due !== undefined).map(([op]) => op) };
}
