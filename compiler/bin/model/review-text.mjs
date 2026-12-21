import { pairedAnswerLines } from "./paired-answer.mjs";
import { pairedDecision } from "./paired-path.mjs";
import { earlyInputLines } from "./early-inputs.mjs";
import { replyTotalLines } from "./reply-total-text.mjs";
import { replyBalanceLines } from "./reply-balance-text.mjs";
import { inputRangeLines } from "./input-ranges.mjs";
import { launchIntervalLines } from "./launch-intervals.mjs";
import { taskReadLines } from "./reply-task-reads.mjs";
import { helperSummary } from "./reply-helpers.mjs";
import { localHighlights,localReadLines,ticketExamples } from "./reply-local-reads.mjs";
import { answerLines } from "./read-answers.mjs";
import { readResultLines } from "./read-results.mjs";
import { coverageLines } from "./reply-coverage.mjs";
import { variantSummary } from "./reply-variants.mjs";
import { followupLines,openFollowups } from "./followup-admission.mjs";
import { contrastSections } from "./single-contrasts.mjs";
import { recordAgreementLines } from "./record-agreement.mjs";
import { remoteLines } from "./remote-rule-text.mjs";
import { assignmentSummary } from "./reply-assignments.mjs";
import { optionLines } from "./display-options.mjs";
import { deferralLines } from "./caller-deferrals.mjs";
import {callerAmountLines} from "./caller-amount-text.mjs";
import {correctionLines} from "./correction-text.mjs";
import { callerActionLines } from "./caller-action-text.mjs";
import { calculationLines } from "./event-calculation-text.mjs";
import { messagePairLines } from "./event-message.mjs";
import { openingLines } from "./event-opening-text.mjs";
import { eventCoverageLines } from "./event-coverage.mjs";
import { alarmLines } from "./blocked-alarm.mjs";
import { blockedReplyLines } from "./blocked-reply.mjs";
import { multipleLines } from "./event-multiple-text.mjs";
import { eventRuleLines } from "./event-rule-text.mjs";
import { finalReadLines } from "./final-reads.mjs";
import { fixedAlarmLines } from "./fixed-alarm.mjs";
import { tokenPairLines } from "./token-pairs.mjs";
import { tokenWriteLines } from "./token-writes.mjs";
import { requestComparisonLines } from "./request-comparisons.mjs";
import { recordLines } from "./event-records.mjs";
import { repeatLines } from "./repeat-entry.mjs";
import { handleLines } from "./handle-answers.mjs";
import { requiredAnswers } from "./batch-origins.mjs";
import { influenceLines } from "./read-influence-text.mjs";
import { restartLines } from "./restart-reads.mjs";
import { carryLines } from "./display-carry.mjs";
import { answeredDisplays, displayLines } from "./display-fields.mjs";
import { displayProofLines } from "./display-proof.mjs";
import { tableLines } from "./reply-table-text.mjs";
import { replyRegionLines } from "./reply-regions.mjs";
import { decisionLines } from "./reply-decisions.mjs";
import { launchLines } from "./launch-fields.mjs";
import { startRuleLines } from "./start-rule-text.mjs";
import { writerCompletionLines } from "./writer-completion.mjs";
import { requestValueLines } from "./request-values.mjs";
import { viewFailureLines } from "./view-replay.mjs";
import { viewProofLines } from "./view-proof-text.mjs";
import { guardLines } from "./guard-at-source-text.mjs";
import { ambiguityLines } from "./view-ambiguity.mjs";
import { guardedLines } from "./guarded-expressions.mjs";
import { blockedExitLines } from "./blocked-exits.mjs";
import { allRefused,refusalLines } from "./failure-guards.mjs";
import { printCompletion } from "./view-completion.mjs";
import { printTicketQuestions } from "./ticket-answers.mjs";
import { printMatchingExamples } from "./matching-examples.mjs";
import { printRecoveryEquations } from "./outgoing-recovery.mjs";
import { recoverySummary } from "./recovery-text.mjs";
import { ticketLookupLines } from "./ticket-lookups.mjs";
import { printLossLookups } from "./lost-replies.mjs";
import { printAfterLoss } from "./loss-review.mjs";
import { printExchanges } from "./exchange-text.mjs";
import { workExclusionLines } from "./work-exclusion.mjs";
import { callerStrategyLines } from "./caller-strategy.mjs";
import { eventStopLines } from "./event-stops.mjs";
import { printDeadlock } from "./deadlock-replay.mjs";
import { originLabel } from "./connections.mjs";
import { printRanking } from "./ranking-text.mjs";
import { printLiveWork } from "./live-work.mjs";
import { workerCallLines } from "./worker-calls.mjs";
import { elapsedLines, eligibleLines, printIssueCutoffs } from "./issue-text.mjs";
import { updateFull } from "./numeric-updates.mjs";
import { textChoiceFull } from "./text-choice.mjs";
import { scaleFull } from "./scale-law.mjs";
import {offeredRecordLines} from "./offered-record.mjs";
import {terminalAmountLines} from "./terminal-amount-text.mjs";
import {receiptOriginLines} from "./receipt-origin-text.mjs";
import {receiptCriterionLines} from "./receipt-criteria.mjs";
import {replyContrastLines} from "./reply-contrasts-text.mjs";
import {claimRuleLines} from "./claim-contrast.mjs";
import {matchRuleLines} from "./match-contrast.mjs";
import { quantityLines } from "./quantity-text.mjs";
import { intervalMultipleLines } from "./interval-contrast-multiples.mjs";
import { roundFull } from "./round-law.mjs";
import { recordFull } from "./request-record-text.mjs";
import { choiceFull } from "./choice-law.mjs";
import { retryLines } from "./retry-handoffs.mjs";
import { afterReadFull } from "./after-read-text.mjs";
import { lossAnswerLines } from "./loss-answer-text.mjs";
import { echoLines } from "./request-echoes.mjs";
import { receiptRequirementLines } from "./receipt-asymmetry-text.mjs";
import { receiptViewLines } from "./receipt-views-text.mjs";
import { interventionLines } from "./receipt-intervention-text.mjs";
import { directionLines } from "./request-direction-review.mjs";
import { influenceDetails } from "./reply-influence-text.mjs";
import { receiptActionLines } from "./receipt-actions.mjs";
import { emptyFull } from "./empty-slots.mjs";
import { printRequestDates } from "./request-date-text.mjs";
import { printTimerPaths } from "./timer-paths.mjs";
import { printRenewals } from "./timer-renewal.mjs";
import { printTimers, printBoundaries } from "./timer-text.mjs";
import { printReplyWindows } from "./reply-window-text.mjs";
import { printInduction } from "./induction-text.mjs";
import { stateInputLines } from "./state-inputs.mjs";
import { assemblyMessages } from "./text-assemblies.mjs";
import { printTimeoutLoops } from "./timeout-loops.mjs";
import { printRecurrence } from "./recurrence.mjs";
import { printGuards } from "./guard-review.mjs";
import {priorRequestLines} from "./prior-requests.mjs";
import {priorReplyLines} from "./prior-replies.mjs";
import { printAnswers } from "./answer-text.mjs";
import { printReceiptPaths } from "./receipt-paths.mjs";
import { printWriteOutcomes } from "./write-outcomes.mjs";
import { printRepeatedCallers } from "./repeated-caller.mjs";
import { printReplyOutcomes } from "./reply-outcomes.mjs";
import { printReleaseRisks } from "./release-witness.mjs";
import { printOwnership } from "./ownership.mjs";
import { cutoffSummary } from "./cutoff-pair.mjs";
import { jobEquation } from "./regressions.mjs";

const list = names => names.join(", ");
function printBatch(batch) {
  if (batch.status !== "sampled") {
    console.log("  Shared Writer, two callers " + batch.status + ". " + batch.error);
    const seen = batch.observed;
    if (seen) {
      const detail = seen.carriesOther && !seen.carriesSubject ?
        " carried caller " + (2-seen.slot) + "'s record alone." :
        " could not be matched to the waiting caller.";
      console.log("    Caller " + (seen.slot+1) + " is waiting. " +
        seen.claim.kind + " #" + seen.claim.attemptId + detail);
    }
    return;
  }
  console.log("  Shared Writer, " + batch.tickets.length + " callers. Both tickets matched after " +
    batch.cases.length + " process kills. The comparison uses the same program without a crash. Each stale reply was rejected.");
  for (const [i, t] of batch.tickets.entries()) {
    console.log("    Caller " + (i+1) + " waited on " + t.claim.kind + " #" + t.claim.attemptId + ". " +
      (t.writerWrites.length ? "Earlier writes for this caller included #" + t.writerWrites.join(", #") :
        "No earlier Writer write carried this caller's record") + ".");
    if (batch.writeGap?.caller === t.id) console.log("    " + batch.writeGap.detail);
  }
  console.log("    One FIFO batch, one recovery owner, time fixed, simulated answers.");
}

const value = x => {
  const text = JSON.stringify(x) ?? "absent";
  return text.length > 125 ? text.slice(0, 124) + "…" : text;
};
const bound = n => n === null ? "no finite limit established" : "≤" + n;
function duration(ms) {
  if (!ms) return "0ms";
  const [unit, name] = [[86400000,"d"],[3600000,"h"],[60000,"min"],[1000,"s"],[1,"ms"]].find(([size]) => ms % size === 0);
  return ms / unit + name;
}
function loop(ex) {
  const path = ex.trace.slice(ex.cycleStart + 1);
  const steps = path.map(p => p.event + (p.line ? " L" + p.line : ""));
  return steps.slice(0, 5).join(" → ") + (steps.length > 5 ? " → …" : "");
}

function printWriteBatch(batch,blocked) {
  if (!batch || batch.status==="unsupported") return;
  if (batch.status!=="explored") {
    console.log("  Write batch check incomplete.",batch.reason);
    return;
  }
  console.log("  One example launch of",batch.operation,"·",batch.nodes.length,"snapshots and",batch.edges,
    "reply choices, including hypothetical timeouts and crash tags."+(blocked?" E0804 still applies.":""));
  const c = batch.control;
  if (c?.status==="proved") {
    console.log("  All successful starts queue",c.initial.sends,"writes. At most",c.maxPending,
      "are pending together after any committed reply.");
    console.log("    Checked",c.nodes.length,"state and queue sizes,",c.edges,
      "slot and reply choices. This counts live requests. It says nothing about their contents or delivery.");
    for (const i of c.idle) console.log("    The graph allows",c.nodes[i].tag,"with no pending request.");
    const g = c.origins;
    if (g?.status==="proved") {
      console.log("  Tracked request arguments across",g.nodes.length,"snapshots and",g.edges,"reply choices.");
      for (const line of requiredAnswers(c)) console.log("   ",line);
      console.log("    This tracks values through retries, including equal inputs. Completion and recipient effects remain open.");
    } else if (g) console.log("    Argument sources remain open.",g.reason);
    const h = c.handles;
    if (h?.status==="proved") {
      console.log("  Followed",h.slots.length,h.resource,"objects from construction through",h.edges,"reply choices.");
      for (const line of handleLines(c)) console.log("   ",line);
      if (h.example) console.log("    Model queue positions ·",
        h.example.path.map(s=>s.reply+" at "+(s.slot+1)).join(" → "),"→",h.example.terminal);
      const x = h.execution;
      if (x?.status==="replayed") {
        console.log("    SQLite ·",x.samePath ? "same sequence" : "different sequence with the same lost match",
          "·",x.trace.slice(1).map(t=>t.event.split("::").at(-1)+" #"+t.input.event.attemptId+" at "+t.atMs+" ms").join(" → "));
        console.log("   ",x.scope);
      } else if (x) console.log("    No SQLite confirmation.",x.reason);
      console.log("    A request from a handle uses one of its fields. The field or value can change. Model paths can be hypothetical.");
    } else if (h) console.log("    Original handles remain open.",h.reason);
  } else if (c) console.log("  No general queue claim.",c.reason);
  const a = batch.attempts;
  if (a?.status==="checked") {
    console.log("  TLC followed an arbitrary live attempt across",a.graph.states,"states and",a.graph.transitions,"transitions.");
    if (a.starvation) {
      const {tag,repeat} = a.starvation;
      console.log("    Without fair service in",tag,"the model can keep answering position",repeat.slot+1,"with",repeat.reply,
        "while the oldest attempt waits.");
    }
    console.log("    Assumption ·",a.assumption);
    console.log("    Each attempt then settles or is cancelled. Completion is a separate question.");
  } else if (a?.status==="idle") {
    console.log("  TLC can reach",a.idle.tag,"with no pending requests before completion.");
    console.log("    Model path ·",a.idle.prefix.map(e=>e.reply+" at position "+(e.slot+1)).join(" → "));
    const x = a.execution;
    if (x?.status==="replayed") {
      console.log("    SQLite stopped on",x.samePath?"the same path.":"a different path to that state.",
        "No caller, active timer or live attempt remained.");
      console.log("    Simulated replies ·",x.trace.slice(1).map(s=>s.atMs+"ms "+s.event+" #"+s.input.event.attemptId).join(" → "));
      if (x.reboots.length) console.log("    Worker restarts with a fresh boot ID ·",x.reboots.length);
    } else console.log("    No confirmed SQLite stop.",x?.reason ?? "");
  } else if (a) console.log("  Attempt retirement remains open.",a.reason);
  if (!batch.pair) return;
  const [first,second] = batch.pair;
  const shown = Object.keys(first.views).length ? " with "+value(first.views) : "";
  console.log("    Both SQLite runs reached",first.terminal.tag+shown+". Different requests received the same reply kinds.");
  for (const run of batch.pair) {
    console.log("     ",run.answers.map(a=>a.event.kind.split("::")[1]+" #"+a.event.attemptId+" "+value(a.body)).join(" → "));
  }
  const hit = second.answers[0], close = hit.closes[0];
  console.log("    In the second run, handling #"+hit.event.attemptId,"cancelled #"+hit.cancelled.join(", #")+".",
    close ? "The close at L"+close.line+" used "+value(close.handle)+"." : "");
  console.log("    No ordinary reply committed for",value(second.unanswered[0])+". A cancelled write may already have taken effect.");
}

function printOrders(orders) {
  if (!orders) return;
  if (orders.error) console.log("  Could not test simultaneous events.", orders.error);
  if (orders.orderCheck?.error) console.log("  Reply order check unavailable.", orders.orderCheck.error);
  const fixed = orders.orderCheck?.checks.find(c=>c.status==="proved");
  if (fixed) {
    console.log("  Proved the same terminal state and fields in either order for",fixed.events.join(" and "));
    console.log("    Same start, both replies commit at one instant, no intervening inputs. Excludes timeouts and intermediate views.");
    printReplyOutcomes(orders.orderCheck.outcomes,value);
  }
  const sameRequests = orders.orderCheck?.requests?.checks.find(c=>c.status==="proved");
  if (sameRequests) {
    console.log("  Proved the same pending request fields in either order for",sameRequests.events.join(" and "));
    console.log("    Same fresh start and reply time, no intervening action. Excludes attempt numbers and cancelled work.");
  }
  const range = orders.orderCheck?.requests?.ranges?.rows.find(r=>r.status==="proved" && r.lower.value!==r.upper.value);
  if (range) {
    const name = range.operation+"."+range.field;
    console.log("  For pending requests after",range.events.join(" and "),"in either order");
    console.log("   ",name,"has minimum",range.lower.value,"and maximum",range.upper.value+".",
      "Both reached in SQLite. No claim about values between them.");
  }
  const label = step => step.event.kind + (step.event.attemptId ? " #" + step.event.attemptId : "");
  const rank = d => d.source==="replyOrder" && d.change.path.startsWith("requests[") ? -1
    : d.change.path.startsWith("emits[") ? 3 : d.outcomes.every(o => o.done) ? 0
    : d.change.path.startsWith("requests[") ? 2 : 1;
  const suffix = o => {
    if (o.done) return "(finished)";
    if (!o.requests.length) return "(unfinished)";
    return "(unfinished, " + list(o.requests.slice(0, 3).map(r => r.kind)) + " outstanding)";
  };
  for (const d of orders.differences.toSorted((a, b) => rank(a) - rank(b)).slice(0, 1)) {
    const [a, b] = d.before.map(label);
    console.log("  Order matters at", duration(d.atMs), "in", d.state + " for", d.change.path);
    if (d.source==="replyOrder") console.log("    Source-guided replies",d.before.map(s=>label(s)+" "+value(s.event.payload)).join(", "));
    if (d.followup) console.log("    Observations match after the pair. Both then receive", label(d.followup), "at", duration(d.followup.atMs));
    for (const [i,steps] of [d.before,d.after].entries()) {
      const retired = d.source==="replyOrder" && steps[1].status==="retired"
        ? " retires reply #" + steps[1].event.attemptId + "," : "";
      const x = i ? d.change.after : d.change.before;
      const text = /^requests\[\d+\]$/.test(d.change.path)
        ? x?.absent ? "leaves no request" : "queues " + x.kind : "gives " + value(x);
      console.log("   ", i ? b : a, "first"+retired,text,suffix(d.outcomes[i]));
    }
  }
  if (orders.differences.length) {
    const more = orders.differences.length - 1;
    if (more) console.log("   ", more, more === 1 ? "more order difference in --json" : "more order differences in --json");
    console.log("  Same inputs, two SQLite runs with a simulated clock and hypothetical replies.");
  } else if (orders.explored.skipped && !orders.explored.compared) {
    console.log("  No complete event pair replayed.", orders.gaps.slice(0, 3).join(", "));
  }
}

function printPairs(sample) {
  if (!sample) return;
  if (sample.error) console.log("  Could not compare uses of the same answer.", sample.error);
  for (const exchange of sample.crossedFields?.slice(0, 3) ?? []) {
    const { request, write, requestLines, writeLines } = exchange;
    console.log("  In one replay,", write.kind, "at L" + writeLines.join(","), "used", exchange.event,
      "from " + request.kind, "at L" + requestLines.join(","));
    for (const subject of exchange.subjects.slice(0, 3)) {
      const moves = subject.changes.slice(0, 5).map(c => c.field + " ← " + c.from);
      console.log("   ", subject.type, request.kind + "." + subject.earlier, "→",
        write.kind + "." + subject.later, "·", list(moves));
    }
  }
  for (const p of sample.pairs.slice(0, 3)) {
    const first = p.request
      ? "same " + p.request.kind + " request and " + p.event.split("::")[1] + " reply"
      : "same " + p.event + " caller input";
    console.log("  Two runs with the", first + ", changing only the starting", list(p.varied));
    for (const c of p.changed.slice(0, 3)) {
      console.log("   ", c.field, value(c.before), "→", value(c.after));
    }
    if (p.alsoChanged.length) console.log("    Other earlier requests differed on", list(p.alsoChanged));
  }
  if (sample.pairs.length) console.log("  These runs use hypothetical answers. Check what each answer is meant to cover.");
  if (sample.pairs.length > 3) console.log(" ", sample.pairs.length - 3, "more pairs in --json");
}

function printReplyData({ replyData: data, fields }, replyRules = []) {
  const partial = data?.unusedFields ?? [];
  if (!data?.onlyCopies.length && !partial.length) return;
  const names = xs => list(xs.slice(0, 4)) + (xs.length > 4 ? " and " + (xs.length - 4) + " more" : "");
  for (const r of partial.slice(0, 4)) {
    if (!r.read.length) {
      console.log("  For", r.reply, "at L" + r.line, "in", r.receivedIn + ", no decision or view reads", names(r.unused) + ".");
      continue;
    }
    console.log("  For", r.reply, "at L" + r.line, "in", r.receivedIn + ", decisions and views read",
      names(r.read), "and leave", names(r.unused), "unused.");
  }
  if (partial.length > 4) console.log("   ", partial.length - 4, "more replies with unused fields in --json");
  if (data.onlyCopies.length) console.log("  No condition, outgoing message or declared view uses these reply values");
  const rows = data.onlyCopies.slice(0, 4);
  for (const r of rows) {
    console.log("   ", r.reply, "at L" + r.line, "in", r.receivedIn,
      r.savedIn.length ? "· copied into " + list(r.savedIn) : "· no state copy");
  }
  if (data.onlyCopies.length > rows.length) console.log("   ", data.onlyCopies.length - rows.length, "more in --json");
  const saved = new Set(rows.flatMap(r => r.savedIn));
  for (const { state, operation, line } of data.writesInStorageStates.filter(w => saved.has(w.state)).slice(0, 3)) {
    const prefix = operation + ".";
    const copies = fields.filter(f => f.lines.includes(line) && f.name.startsWith(prefix)
      && !f.name.slice(prefix.length).includes(".") && f.copyFrom.length === 1 && f.copyFrom[0][0] === "arg");
    if (copies.length) console.log("    In", state + ", the write at L" + line, "copies starting values",
      list(copies.slice(0, 4).map(f => f.name + " ← " + f.copyFrom[0].slice(1).join("."))));
  }
  for (const v of data.terminalLiterals.filter(v => saved.has(v.state)).slice(0, 3)) {
    console.log("    In", v.state + ", view", v.view, "at L" + v.line, "returns", value(v.value));
  }
  const mentioned = new Set([...rows, ...partial.slice(0, 4)].map(r => r.reply));
  for (const [reply, guards] of Map.groupBy(replyRules.filter(r => mentioned.has(r.target)), r => r.target)) {
    console.log("    Separate runtime rules on", reply, "·", names(guards.map(r => r.name + " at L" + r.line)));
  }
  console.log("  The reply kind can matter. This source check excludes runtime rules and direct state access.");
}

function describe(current, connections, replies, replyRules) {
  const a = current.automatic;
  if (!a) return;
  const g = current.inputCoverage;
  console.log("  Model explored", g.states, "snapshots and", g.edges, "steps." + (a.openGuards ? " Some data tests allow both branches." : ""));
  if (a.noTerminalRoute) console.log("  No way to finish from", list(a.noTerminalRoute.tags));
  if (a.obligations.noRouteToEmpty) console.log("  Jobs can get stranded in", list(a.obligations.noRouteToEmpty.tags));
  if (a.orderedWrites) {
    console.log("  TLC checked completion assuming each oldest attempt eventually gets a reply or is cancelled on entry.");
    console.log(a.orderedWrites.allFairRunsTerminate ?
      "    Under that assumption every model run finishes." :
      "    Even with that service, the model allows writes to continue forever.");
  }
  if (a.fairActiveLoopWithoutNewCallers) {
    const p = a.conditionalProgress;
    if (p.activeLoopWithBoth && (p.remoteRoutes.length || p.localCalls.length)) {
      console.log("  Even with recurring service replies, work can repeat after callers stop.");
      console.log("   ", loop(p.activeLoopWithBoth));
    } else {
      console.log("  Work can repeat after callers stop.");
      if (p.oneMinimalSetToEndActiveWork?.length) {
        console.log("  Active work ends if answers keep coming on", list(p.oneMinimalSetToEndActiveWork));
      } else console.log("   ", loop(a.fairActiveLoopWithoutNewCallers));
    }
  } else if (a.fairActiveLoop) console.log("  Work can repeat with new caller inputs.");
  else console.log("  Active work settles into a caller wait or terminal under the model's fairness assumptions.");
  if (a.callerWaits.length) console.log("  Can wait for a caller in", list(a.callerWaits));
  for (const d of a.deferred) {
    if (d.atTerminal) console.log("  Queued", d.event, "can be left over at", list(d.atTerminal.tags));
    if (d.queuedForeverBeforeTerminal) console.log("  Queued", d.event, "can wait forever before completion.");
  }
  for (const t of a.timers) {
    if (t.postponedForever) console.log("  The abstract model can postpone",t.event,"forever.");
    if (t.consumedInPlace) console.log(" ", t.event, "can fire without rearming in", t.state);
  }
  const alarms = current.projection?.timerDeclarations ?? [];
  for (const alarm of alarms.slice(0, 4)) {
    console.log(" ", alarm.state, "schedules", alarm.event, "after", duration(alarm.afterMs), "at L" + alarm.line);
  }
  for (const w of a.timing.windows) {
    if (w.status === "once") {
      console.log(" ", w.operation, "· no repeated queue in the explored model.");
      continue;
    }
    const limit = w.status === "fixed" ? "first issue + " + duration(w.firstOffsetMs) : w.status;
    console.log(" ", w.operation, "cutoff", limit + (w.gap ? " at L" + w.gap.line + " " + w.gap.reason : ""));
  }
  for (const r of a.timing.guards) {
    if (r.entryOffsetMs !== null) {
      console.log(" ", r.timer, "is due after", duration(r.afterMs) + ", L" + r.line,
        "tests now", r.comparison, "a deadline set to entry +", duration(r.entryOffsetMs) +
        (r.preservedOnStay ? "" : " (may change on stay)"));
    }
  }
  for (const op of a.operations) {
    if (op.maxPending > 1) console.log("  Up to", op.maxPending, op.operation, "requests share one reply handler.");
    if (op.ignore) console.log("  Can ignore replies on", op.operation, "in", list(op.ignore.tags));
    if (op.sameAttemptForever) console.log("  Can wait forever for the same", op.operation, "reply.");
  }
  const repeated = a.requests.filter(r => r.kind === "write" && r.reissueAfterLoss).map(r => r.operation);
  if (repeated.length) console.log("  Can issue another write after losing a reply on", list(repeated));
  for (const c of connections.slice(0, 5)) {
    const labels = c.sources.map(s => [s.event, ...s.path].join("."));
    console.log(" ", c.field, "at L" + c.lines.join(",") + " comes from", labels.join(" or "));
    if (c.sources.length !== 1) continue;
    const s = c.sources[0];
    const origins = replies.find(r => r.field === c.field)?.replies ?? [];
    const reported = new Set();
    if (origins.length > 1) console.log("    Several answers can supply this value. See --json.");
    if (origins.length === 1) {
      const o = origins[0];
      if (o.later || o.links.some(l => !l.equal) || !s.matches.length) {
        console.log("    From", originLabel(o), o.lines.length ? "for request at L" + o.lines.join(",") : "");
      }
      for (const link of o.links.slice(0, 4)) {
        if (link.equal) console.log("    Same value for", link.earlier, "and", link.later, "on this path");
        else console.log("   ", link.earlier, "uses", link.source.slice(0, 80) + ".", link.later, "uses", link.use.slice(0, 80));
        reported.add(link.earlier);
      }
    }
    for (const { sources, uses } of s.matches.slice(0, 4)) {
      if (sources.every(n => reported.has(n))) continue;
      console.log("    Same value for", list(sources), "and", list(uses));
    }
  }
  if (connections.length > 5) console.log("   ", connections.length - 5, "more input sources in --json");
  printReplyData(current.requestSources, replyRules);
  const releases = current.requestSources.releases;
  if (releases.length) {
    const linked = releases.filter(r => r.links.length || r.derived?.length).length;
    const guarded = releases.filter(r => r.links.some(l => l.guarded)).length;
    console.log("  Replies that close jobs ·", linked, "of", releases.length,
      "linked to a request field on fresh runs ·", guarded, "with a declared check on delivery.");
    const derived = new Map();
    for (const r of releases) for (const link of r.derived ?? []) {
      const equation = jobEquation(r.resource, link);
      if (!derived.has(equation)) derived.set(equation, []);
      derived.get(equation).push(r.reply);
    }
    for (const [equation, replies] of [...derived].slice(0, 4)) {
      console.log("    On fresh starts", equation, "at", list(replies));
    }
    if (derived.size > 4) console.log("   ", derived.size - 4, "more job equations in --json");
  }
  const groups = new Map();
  for (const h of a.history) {
    if (h.kind !== "terminal" || !h.alwaysHandled.length) continue;
    const key = list(h.alwaysHandled.map(event => {
      const n = h.minimumHandled[event];
      return n > 1 ? event + " at least " + n + " times" : event;
    }));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h.name);
  }
  for (const [inputs, names] of [...groups].slice(0, 4)) {
    console.log("  Before", names.join(" or ") + ", must handle", inputs);
  }
  const writes = a.recipientWrites.methods;
  if (writes.length) {
    console.log("  Writes per instance");
    for (const m of writes.slice(0, 6)) {
      console.log("   ", m.method, " queued", bound(m.maxQueued) + ", distinct bodies",
        m.maxDistinctPayloads === null ? "unknown" : bound(m.maxDistinctPayloads));
    }
    if (writes.length > 6) console.log("   ", writes.length - 6, "more in --json");
    console.log("  With lasting atomic deduplication by method and full body, distinct bodies also bound recipient commits.");
  }
}

function printChange(c, guarded) {
  const timed = /^timers\[\d+\]\.due$/.test(c.path);
  const show = n => timed && typeof n === "number" ? duration(n) + " from start" : value(n);
  const path = timed ? "Alarm due" : (c.operation ? c.operation + " " : "") + c.path;
  console.log(" ", path, show(c.before), "→", show(c.after));
  if (c.publicChange) console.log(" ", c.publicChange.path, value(c.publicChange.before), "→", value(c.publicChange.after));
  if (c.input) console.log("  Start", value(c.input));
  if (c.event && c.rolledBack) console.log("  Then dispatch", value(c.event), "Both SQLite transactions rolled back.");
  if (!c.trace?.length) return;
  const lines = c.trace.map(({ atMs, init, event }) => {
    if (init) return "start " + value(init);
    const attempt = event.attemptId ? " #" + event.attemptId : "";
    const payload = event.payload === undefined || event.timerId ? "" : " " + value(event.payload);
    return duration(atMs) + " " + event.kind + attempt + payload;
  });
  if (lines.length > 8) lines.splice(3, lines.length - 6, "…");
  console.log("  Replayed" + (guarded ? " with executable guards" : "") + " using simulated replies");
  let text = "    ";
  for (const step of lines) {
    const sep = text.trim() ? " → " : "";
    if (sep && text.length + sep.length + step.length > 108) { console.log(text); text = "    → " + step; }
    else text += sep + step;
  }
  console.log(text);
}

// Results comparing two builds come first. Changing the inputs to a
// single build is a different experiment, even if the numbers differ.
function printChanges(r) {
  if (!r.changes.length) return;
  const priority = x => x.basis === "declaration" ? 0 : x.kind === "request-bound" ? 1 :
    x.kind === "outgoing" && (x.fact.plus || x.fact.divisor || x.fact.factor) ? 1 :
    x.basis === "model" ? 3 : 2;
  const grouped = new Map(), rows = [];
  for (const item of r.changes.toSorted((a,b) => priority(a) - priority(b))) {
    if (item.kind !== "induction") { rows.push(item); continue; }
    const first = grouped.get(item.text);
    if (first) first.subject += ", " + item.subject;
    else { const copy = { ...item }; rows.push(copy); grouped.set(item.text, copy); }
  }
  console.log("  Changes in declarations, source or model facts");
  for (const item of rows.slice(0, 6)) {
    const at = item.lines?.length ? " L" + item.lines.join(",") : "";
    console.log("   ", item.subject + at, "·", item.text, "(" + (item.basis ?? "source") + ")");
    if (item.kind === "declaration-changed") console.log("      ", value(item.before.body), "→", value(item.after.body));
  }
  if (rows.length > 6) console.log("   ", rows.length - 6, "more in --json");
  if (rows.some(x => x.kind === "request-bound") && !r.evidence.boundReplay?.trials.some(t => t.requests)) {
    console.log("  A weaker bound alone does not show an extra request.");
  }
}

function printBoundReplay(sample) {
  if (!sample) return;
  if (sample.error) { console.log("  Request replay unavailable.", sample.error); return; }
  const actual = sample.trials.filter(t => t.requests);
  const seen = new Set();
  for (const t of actual) {
    const d = t.change;
    console.log("  SQLite ·", t.operation, "queued", t.count, "by", duration(t.trace.at(-1).atMs) +
      ", past the previous " + t.basis + " limit of " + t.previousLimit + ".");
    if (d && !seen.has(JSON.stringify(d))) {
      console.log("    After", d.sharedInputs, "shared inputs ·", d.event, "at", duration(d.atMs));
      console.log("    Previous", d.previousState + ", candidate", d.currentState + " ·", d.path, value(d.before), "→", value(d.after));
      seen.add(JSON.stringify(d));
    }
    if (!d) console.log("    Candidate count only. No shared difference confirmed.");
    if (t.status === "disagreement") console.log("   ", t.reason);
  }
  if (actual.length) console.log("  Simulated time and replies. Queue counts do not measure recipient commits.");
  if (sample.trials.length > actual.length) console.log("  Some changed limits have no replay. See --json.");
}

function printSourceReplay(change) {
  if (!change) return;
  console.log("  SQLite ·", change.path, value(change.before), "→", value(change.after),
    "after", change.sharedInputs, "shared inputs.");
  const view = change.publicChange;
  if (view) console.log("   ",view.path,value(view.before),"→",value(view.after));
  for (const { init, event, atMs, claimAtMs } of change.inputs) {
    if (claimAtMs !== undefined) console.log("    " + duration(claimAtMs), "start pending requests");
    const data = init ?? event?.payload;
    console.log("    " + duration(atMs), (event?.kind ?? "start") + (data === undefined ? "" : " " + value(data)));
  }
  console.log("    Both releases committed these inputs. Simulated clock and replies, guards enabled.");
}

function compare(r, e) {
  const c = e.proof?.change ?? e.search?.change;
  if (c) {
    printChange(c, !!e.search?.change);
    const request=pairedDecision(r,c)?.request;
    if (request) console.log("  "+request);
  }
  if (!e.sourceReplay?.change) for (const line of pairedAnswerLines(r,c)) console.log("  "+line);
  printBoundReplay(e.boundReplay);
  for (const line of cutoffSummary(e,duration)?.lines ?? []) console.log("  "+line);
  if (e.upgrade) {
    const { status, explored, change } = e.upgrade;
    console.log("  Upgrade", status + ".", explored.checkpoints, "old checkpoints,", explored.continuations, "continuations.");
    const interrupted = ({ settled, reply, outstanding }) =>
      settled.kind + "::" + reply.tag + (reply.value === undefined ? "" : "(" + value(reply.value) + ")") +
      " with " + outstanding.kind + " outstanding";
    if (change) {
      const events = xs => xs.flatMap(x => {
        if (x.partial) return [interrupted(x.partial)];
        return x.replies?.map(reply => reply.tag) ?? [x.event?.kind ?? (x.claim ? "claim" : x.pump ? "pump" : "start")];
      });
      console.log("  Replayed", [...events(change.prefix), "upgrade", ...events(change.suffix)].join(" → "));
      console.log(" ", change.operation ?? "", change.path, value(change.before), "→", value(change.after));
    }
    const m = e.migrationHistory;
    if (m?.change) {
      const { prefix,suffix,state,path,before,after } = m.change;
      console.log("  Reproduced a change from an old SQLite job in",state.tag);
      for (const part of [prefix,suffix]) {
        if (part === suffix) console.log("    Reopen both copies");
        for (const a of part) {
          if (a.partial) {
            console.log("   ",duration(a.atMs),interrupted(a.partial));
            continue;
          }
          const input = a.init ?? a.event?.payload ?? a.replies;
          console.log("   ",duration(a.atMs),a.event?.kind ?? (a.init ? "start" : "pump"),
            input === undefined ? "" : value(input));
        }
      }
      console.log("   ",path,value(before),"→",value(after));
    } else if (m?.status === "private-only") {
      console.log("  Reached a changed private value. No visible difference in the tested continuations.");
    } else if (m) console.log("  No migration difference replayed on a real checkpoint.",m.error ?? "");
    if (e.proof?.migration) console.log("  Saved field correspondence", e.proof.migration.status);
  }
  printChanges(r);
  if (e.compatibility) console.log("  Declared interfaces", e.compatibility.status);
  printGuards(e,value);
  for (const line of priorRequestLines(e,value)) console.log("  "+line);
  for (const line of priorReplyLines(e)) console.log("  "+line);
  if (e.proof && !c && !e.sourceReplay?.change) console.log(e.proof.status === "proved"
    ? "  Proved equal fresh decisions, public views and executable guards."
    : "  Fresh equivalence " + e.proof.status + (e.proof.error ? ". " + e.proof.error : ""));
  if (e.proof?.incomingMigration?.status === "matched") {
    const basis = e.proof.incomingMigration.basis === "directCopies" ? "direct field copies" : "matching code";
    console.log("  Existing migration and stored schemas agree by", basis + ".");
  }
  if (e.proof?.status === "proved" && e.current?.automatic?.omittedRuntimeRules) {
    console.log("  Equal guards can reject the same input in both programs.");
  }
  if (e.proof?.status === "proved" && e.proof.normalizations?.length) {
    console.log("  Matched using", list(e.proof.normalizations));
    if (e.proof.equalBounds?.length) console.log("  Rejected inputs and direct validator calls may show different predicate text.");
  }
  if (!c && e.search && !e.sourceReplay?.change && e.cutoffPair?.status!=="changed" && !e.boundReplay?.trials.some(t => t.change) &&
      e.guardHistories?.status !== "changed" && e.validatorHistories?.status !== "changed" && !e.migrationHistory?.change) {
    if (e.sourceReplay?.error) console.log("  Paired search unavailable.", e.sourceReplay.error);
    if (e.displayProof?.status === "proved") {
      for (const line of displayProofLines(e.displayProof)) console.log(" ", line);
      const omitted = e.displayProof.omittedTerminalValues;
      const fields = omitted.slice(0, 6).map(x => x.includes(".") ? x : x + " payload");
      if (omitted.length) console.log("  Terminal data outside the proof ·", list(fields) + (omitted.length > 6 ? ", …" : ""));
      console.log("  No difference found in the sample. Full decision equivalence remains unproved.");
    } else if (e.search.status === "sampled") console.log("  No differing execution found in the sample. Equivalence remains unproved.");
    else console.log("  Search", e.search.status + ".", e.search.error ?? "See --json for limits.");
  }
  if (!c && !e.sourceReplay?.change && e.search?.uncovered) {
    const { before, after } = e.search.uncovered;
    for (const [side, unseen] of [["Before", before], ["After", after]]) {
      if (unseen.terminal?.length) console.log(" ", side + ", comparison never reached", list(unseen.terminal.slice(0, 6)));
    }
  }
  console.log(e.upgrade ? "  Upgrade samples cover selected histories only." :
    e.validatorHistories?.status === "changed" || e.guardHistories?.status === "changed" ? "  Targeted SQLite restarts only. Adapter replies are simulated." :
    "  No live upgrade was exercised in this comparison.");
}

function printExpressions(e, both) {
  for (const [which, report] of [["Candidate",e.currentExpressions],["Previous",e.previousExpressions]]) {
    if (!report) continue;
    const label = both ? which + " · " : "";
    const f = report.firstFailure;
    if (!f) {
      if (report.error) console.log("  " + label + "Expression replay unavailable.", report.error);
      else {
        for (const line of guardedLines(report)) console.log("  "+label+line);
        const proved=report.afterAdmission?.checks.filter(r=>r.status==="proved").length??0;
        if (proved<report.open) console.log("  " + label + "No confirmed failure in",
          report.explored.paths+(report.withGuards?.paths??0), "candidate paths. Safety remains open.");
      }
      continue;
    }
    const at = f.from ? f.from + " on " + f.event : "init";
    console.log("  " + label + "SQLite reproduced", f.message, "during " + at + ".");
    const path = f.trace.map(({ init,event,atMs }) => {
      const input = init ?? event.payload;
      return duration(atMs) + " " + (event?.kind ?? "start") + (input === undefined ? "" : " " + value(input));
    });
    for (const step of path) console.log("    " + step);
    console.log("    Search started at L" + f.target.line, f.target.label + ". Guards enabled, simulated clock and replies.");
  }
}

function printDeclared(c) {
  if (!c || c.status === "invalid") return;
  if (c.status === "bounded") {
    const n = c.claims.length, w = c.witnesses.length;
    const ok = [
      n && (n + (n === 1 ? " property" : " properties") + " checked"),
      w && (w + (w === 1 ? " witness" : " witnesses") + " reached"),
    ].filter(Boolean).join(", ");
    console.log("  Declared requirements ·", ok, "in the bounded model.");
  } else if (c.status === "counterexample") {
    const violated = c.claims?.filter(x => x.status === "violated") ?? [];
    for (const v of violated) console.log("  Declared requirement failed in the model ·", v.name, "at L" + v.line);
    const steps = c.trace?.map(s => s.event + " → " + s.state) ?? [];
    if (steps.length > 6) steps.splice(2, steps.length - 5, "…");
    if (steps.length) console.log("  Contract trace", steps.join(" · "));
    for (const v of violated) if (v.execution?.summary) console.log(" ",v.execution.summary);
  } else if (c.status !== "no-claims") {
    console.log("  Declared requirements", c.status + ".");
  }
  const samples = c.witnesses?.filter(w => w.execution) ?? [];
  if (samples.length) {
    console.log("    Witness samples use simulated time and external replies. See --json for inputs and observations.");
    for (const w of samples) console.log("    " + w.name + " · " + w.execution.summary);
  }
  if (c.assumptions?.length) console.log("    Assumptions and fairness declarations ·", c.assumptions.length + ". See --json.");
}

function printScope(e, both) {
  const a = e.current?.automatic;
  if (!a?.omittedContractItems) return;
  const count = a.omittedContractItems, n = a.omittedRuntimeRules;
  const what = n ? " including " + n + " executable " + (n === 1 ? "rule" : "rules") : "";
  console.log("  Automatic model sets aside", count, "contract " + (count === 1 ? "item" : "items") + what + ".");
  if (both) console.log("  The equivalence check includes executable guards.");
  if (!e.currentContract) console.log("  Run gamma verify separately for declared properties.");
  else console.log("  External policies and companion files need a separate check.");
}

function printSamples(r, e, failures) {
  for (const [name, runs] of [["Previous", e.previousExecutions], ["Current", e.currentExecutions]]) {
    if (!runs) continue;
    const sampled = runs.status === "sampled";
    if (failures === sampled) continue;
    const { explored: x, disagreement, firstFailure } = runs;
    const prefix = r.files.length === 2 ? name + " execution" : "Execution";
    if (sampled) {
      const inspected = name === "Current" ? e.current : e.previous;
      const note = (inspected?.automatic?.omittedRuntimeRules ? " Model samples omit executable guards." : "") +
        (runs.truncated.includes("limit") ? " Input limit reached." : "");
      console.log(" ", prefix + " matched the model on", x.decisions, "sampled decisions." + note);
      for (const line of restartLines(runs)) console.log("    "+line);
      const lines = decisionLines(runs);
      if (lines.length) {
        console.log("    Proved terminal states or result tags. A public view can display other text.");
        for (const line of lines) console.log("    "+line);
      }
      const more = x.replyPaths?.additionalEndings;
      if (more?.length) console.log("    Replaying guarded reply examples in the model also reached", list(more)+".");
      const paths = x.eventPaths;
      if (paths) console.log("    Replayed", paths.completed, "of", paths.available, "SQLite event histories against the graph." +
        (paths.skipped ? " Skipped "+paths.skipped+" outside the replay bounds." : "") +
        (paths.additionalEndings.length ? " This also reached "+list(paths.additionalEndings)+"." : ""));
      const starts=x.startPaths, tags=starts?.additionalInitialStates??[];
      if (tags.length || starts?.skipped) console.log("    Replayed", starts.completed, "of", starts.available,
        "SQLite starts against the graph." +
        (starts.skipped ? " Skipped "+starts.skipped+" outside the replay bounds." : "") +
        (tags.length ? " This also matched "+list(tags)+(tags.length===1?" as an initial state.":" as initial states.") : ""));
      const only = runs.terminalCoverage?.modeledOnly ?? [];
      if (only.length) console.log("    Model includes", list(only.slice(0, 6)) + ". No execution sample finished there in this graph check.");
    } else if (allRefused(runs)) {
      for (const line of refusalLines(runs,value)) console.log(" ",r.files.length===2 ? name+" · "+line : line);
    } else {
      console.log(" ", prefix+(firstFailure && runs.program?.ignoredEnforcements?" without executable guards":""), runs.status + ".", disagreement?.reason ?? firstFailure?.message ?? runs.error ?? "");
      if (firstFailure?.view) console.log("    While reading",firstFailure.view,"after the decision.");
      if (runs.withGuards?.status==="repeated") {
        const f = runs.withGuards.failure;
        console.log("    With rules enabled, "+(f.view?"reading "+f.view:"the generated decision")+" also failed.",f.message);
      }
      if (runs.withGuards?.reason) console.log("    Replay with rules incomplete.",runs.withGuards.reason);
      const d = disagreement ?? firstFailure;
      if (d?.trace) console.log("  Replay without owner guards", d.trace.map(t => t.event?.kind ?? value(t.init)).join(" → "));
      if (d?.taken) console.log("  Missing step", value(d.taken));
      if (d?.field) console.log("  Check", d.field);
    }
  }
}

function candidateExamples(e, both) {
  printCompletion(e.currentExecutions,value);
  for (const line of ambiguityLines(e.currentExecutions,value)) console.log(" ",line);
  printTicketQuestions(e.currentExecutions, e.ticketRecovery);
  printMatchingExamples(e.currentExecutions,value);
  const pairs = e.currentExecutions?.authorityPairs;
  for (const r of [e.receiptPaths,e.reopenedReceipts]) if (r?.status === "unverified")
    console.log("  Could not replay the receipt comparison.", r.error);
  if (both) {
    const counts = [
      [e.orders?.differences.length, "order differences"],
      [e.repeatedCallers?.witnesses.length, "repeated submissions"],
      [e.writeOutcomes?.callers.length, "examples of callers retiring requests", "example of a caller retiring a request"],
      [e.writeOutcomes?.answers.length, "matching terminal answers"],
      [e.receiptPaths?.samples.filter(s => s.difference).length, "receipt differences"],
      [e.reopenedReceipts?.samples.filter(s => s.difference).length, "receipt differences after reopening", "receipt difference after reopening"],
      [pairs?.pairs.length, "same-answer comparisons"],
      [pairs?.crossedFields?.length, "crossed fields"],
    ].filter(([n]) => n);
    if (counts.length) {
      console.log("  Within the candidate alone ·", counts.map(([n,plural,singular=plural.slice(0,-1)]) =>
        n + " " + (n===1 ? singular : plural)).join(", ") + ".");
      console.log("    Run gamma review on the candidate alone for examples.");
    }
    if (e.orders?.error || pairs?.error) console.log("  Some candidate examples unavailable. See --json.");
    return;
  }
  printWriteBatch(e.writeBatches,e.current?.diagnostics?.some(d=>d.code==="E0804"));
  printOrders(e.orders);
  printAnswers(e.currentAnswers,value);
  printRepeatedCallers(e.repeatedCallers);
  printWriteOutcomes(e.writeOutcomes,value);
  printReceiptPaths(e.receiptPaths,value,e.reopenedReceipts);
  printPairs(pairs);
}

export function printReview(r, out) {
  const e = r.evidence, both = r.files.length === 2;
  console.log(r.status.toUpperCase(), r.files.join(" → "));
  if (r.error || r.blocked) console.log(" ", r.error ?? r.blocked);
  for (const line of guardLines(e.guardDomain)) console.log(" ",line);
  printSourceReplay(e.sourceReplay?.change);
  if (e.sourceReplay?.change) for (const line of pairedAnswerLines(r,e.sourceReplay.change)) console.log("  "+line);
  printExpressions(e, both);
  for (const side of ["current","previous"]) {
    const hazard=e[side+"Evaluations"]?.rules?.rows?.find(r=>r.protocol && !r.atSource);
    if (hazard && !e[side+"Expressions"]?.firstFailure) {
      const prefix=both?side+" · ":"";
      console.log("  "+prefix+"Rule "+hazard.name+" at line "+hazard.line+" · "+hazard.protocol.message);
      console.log("    Typed exchange only. Reachability unconfirmed.",value(hazard.protocol.tuple));
    }
  }
  const blocked=blockedExitLines(e);
  for (const line of blocked) console.log("  "+line);
  if (blocked.length)
    console.log("  The proof checks all incoming decisions. The local examples after launch use hypothetical saved values.");
  for (const name of ["current","previous"]) {
    const views=e[name+"Views"];
    if (!views) continue;
    const label = both ? (name==="current" ? "Candidate · " : "Previous · ") : "";
    for (const line of viewFailureLines(views)) console.log("  "+label+line);
    for (const line of viewProofLines(views,label)) console.log("  "+line);
  }
  printDeclared(e.currentContract);
  if (e.currentChecks) {
    console.log("  Commit checks · "+e.currentChecks.status);
    for (const f of e.currentChecks.failures) console.log("    "+f.id+" · "+f.reason);
  }
  for (const part of [e.compatibility, e.previousContract, e.currentContract, e.previous, e.current]) {
    for (const d of part?.diagnostics?.slice(0, 4) ?? []) {
      console.log(" ", d.code, d.file ?? part.file, d.line ? "L" + d.line : "", d.message);
    }
  }
  if (e.validators) {
    console.log("  Scalar validators only ·", e.validators.status, e.validators.error ?? "");
    for (const v of e.validators.checks) {
      if (v.status === "equal") console.log("   ", v.name, "accepts exactly the same values.");
      if (v.status === "extended") console.log("   ", v.name, "still accepts all previous values.");
      if (v.lost) console.log("   ", v.name, "previously accepted", value(v.lost.value), "and now rejects it.", v.lost.after.error);
      if (v.added) console.log("   ", v.name, "now accepts", value(v.added.value), "which previously failed.");
      if (v.reason) console.log("   ", v.name, v.reason);
    }
  }
  if (e.validatorHistories) {
    const h = e.validatorHistories;
    for (const w of h.witnesses) {
      const acted = w.phase === "context" ? "reopening with saved" :
        w.phase === "deferred" ? "reopening a previously queued" :
        w.phase === "reply" ? "answering an old request with" : "sending";
      const input = w.path ? w.path + " = " + value(w.value) : w.event + " " + value(w.value);
      console.log("  SQLite ·",acted,input,"from",w.state,
        "worked before. The candidate rejected it with",w.after.error + ".");
    }
    if (h.status !== "changed") console.log("  Lost value has no confirmed old history.", h.error ?? "");
  }
  if (e.deadlock) printDeadlock(e.current, e.deadlock);
  for (const line of eventStopLines(e)) console.log("  "+line);
  const options=callerStrategyLines(e.callerStrategies,e.currentInduction?.digest);
  for (const line of options) console.log("  "+line);
  const stronger=options.length?[]:workExclusionLines(e);
  for (const line of stronger) console.log("  "+line);
  printSamples(r, e, true);
  if (both) compare(r, e);
  printScope(e, both);
  if (e.recovery) {
    if (both) console.log("  Recovery tests cover the candidate only.");
    recoverySummary(e.recovery, r.lossLookups?.map(l => l.write));
    printRecoveryEquations(e.recoveryEquations);
    const limits = e.recoveryRequestLimits;
    if (limits?.status === "sampled") console.log("  Numeric request limits matched",limits.before,
      "checks before restart and",limits.after,"after restart, counting repeated paths.");
    if (limits?.status === "disagreement") console.log("  A request during recovery contradicted a proved limit on",
      limits.firstMismatch.target,limits.firstMismatch.field + ".");
    if (limits?.status === "unverified") console.log("  Could not check numeric limits during recovery.",limits.error);
    if (e.batchRecovery) printBatch(e.batchRecovery);
  }
  const agreed = e.currentExecutions?.status !== "disagreement";
  if (!both && agreed) {
    for (const line of influenceLines(e.readInfluence,value)) console.log("  "+line);
    for (const line of requestComparisonLines(e)) console.log("  "+line);
    for (const line of tokenPairLines(e)) console.log("  "+line);
    for (const line of tokenWriteLines(e,{omitDirect:true})) console.log("  "+line);
    printExchanges(e.currentExchanges);
    for (const line of requestValueLines(e,{includeCondition:true})) console.log("  "+line);
    printIssueCutoffs(e.currentCutoffs);
    for (const line of workerCallLines(r)) console.log("  "+line);
    for (const line of elapsedLines(e.currentCutoffs,e.currentInduction)) console.log("  "+line);
    for (const line of eligibleLines(e.currentCutoffs,e.currentInduction)) console.log("  "+line);
    for (const line of receiptActionLines(e)) console.log("  "+line);
    for (const line of retryLines(e.retryHandoffs,e.afterRead)) console.log("  "+line);
    for (const line of afterReadFull(e.afterRead)) console.log("  "+line);
    for (const line of lossAnswerLines(e,e.currentExecutions?.program?.digest)) console.log("  "+line);
    for (const line of echoLines(e.requestEchoes,e.currentExecutions?.program?.digest)) console.log("  "+line);
    for (const line of influenceDetails(e,out)) console.log("  "+line);
    for (const line of emptyFull(e.emptySlots)) console.log("  "+line);
    for (const line of tableLines(e.replyTables,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of coverageLines(e.replyCoverage,e.currentInduction?.digest,e)) console.log("  "+line);
    for (const line of readResultLines(e.readSafety,e.replyCoverage,e.currentInduction?.digest,e)) console.log("  "+line);
    for (const line of answerLines(e.readSafety,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of finalReadLines(e,e.currentInduction?.digest)) console.log("  "+line);
    const callerReads=taskReadLines(e.replyTaskReads,e.currentInduction?.digest);
    if (callerReads.length) {
      console.log("  At the remote reply commit, before Writer delivery. input is the reply payload, saved the prior state.");
      for (const line of callerReads) console.log("    "+line);
    }
    const deliveries=localReadLines(e.replyLocalReads,e.currentInduction?.digest);
    if (deliveries.length) {
      console.log("  At the Writer commit, if the caller accepts the answer. input is the local reply payload.");
      for (const line of deliveries) console.log("    "+line);
      for (const line of ticketExamples(e.replyLocalReads,e.currentInduction?.digest)) console.log("    "+line);
      const duplicate=localHighlights(e.replyLocalReads,e.currentInduction?.digest)[0];
      if (duplicate?.length>1) for (const line of duplicate) console.log("    "+line);
      console.log("  SQLite used two real tickets with simulated external answers. The evidence verifier is a test double.");
    }
    if (r.status==="analyzed")
      for (const line of recordAgreementLines(e,e.currentInduction?.digest)) console.log("  "+line);
    if (r.status==="analyzed") for (const {heading,examples} of contrastSections(e,e.currentInduction?.digest)) {
      if (heading) console.log("  "+heading);
      for (const line of examples) console.log((heading?"    ":"  SQLite · ")+line);
    }
    for (const line of remoteLines(e.remoteRules,e.currentInduction?.digest)) console.log("  "+line);
    for (const show of [followupLines,openFollowups])
      for (const line of show(e.followupAdmission,e.currentInduction?.digest)) console.log("  "+line);
    if (r.status==="analyzed") for (const line of replyTotalLines(e,false,out)) console.log("  "+line);
    if (r.status==="analyzed") for (const line of replyBalanceLines(e,false,out)) console.log("  "+line);
    const assignments=[...assignmentSummary(e.replyAssignments,e.currentInduction?.digest),
      ...helperSummary(e.replyHelpers,e.currentInduction?.digest),
      ...variantSummary(e.replyVariants,e.currentInduction?.digest)];
    if (assignments.length) {
      console.log("  Proved on a matching reply and successful read. saved is the prior state, next the committed state.");
      for (const line of assignments) console.log("    "+line);
    }
    const regions=replyRegionLines(e.replyRegions,e.currentInduction?.digest);
    if (regions.length) {
      console.log("  Proved reply decisions. Admission and reachability remain separate.");
      for (const line of regions) console.log("    "+line);
    }
    for (const line of choiceFull(e.choices)) console.log("  "+line);
    for (const line of launchLines(e)) console.log("  "+line);
    for (const line of recordFull(e.requestRecords)) console.log("  "+line);
    if (r.status==="analyzed") {
      for (const line of directionLines(e,out)) console.log("  "+line);
      for (const line of receiptRequirementLines(e,out)) console.log("  "+line);
      for (const line of receiptViewLines(e,out)) console.log("  "+line);
      for (const line of interventionLines(e,out)) console.log("  "+line);
    }
    for (const line of updateFull(e.numericUpdates)) console.log("  "+line);
    for (const line of scaleFull(e.scaling)) console.log("  "+line);
    for (const line of carryLines(e.displayCarry,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of displayLines(e.displayFields,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of answeredDisplays(e)) console.log("  "+line);
    for (const line of roundFull(e.rounding)) console.log("  "+line);
    if (r.status==="analyzed")
      for (const line of intervalMultipleLines(e.intervalMultiples,e.currentInduction?.digest)) console.log("  "+line);
    if (r.status==="analyzed")
      for (const line of receiptCriterionLines(e.remoteRules,e.currentInduction?.digest)) console.log("  "+line);
      for (const line of receiptOriginLines(e,e.currentInduction?.digest)) console.log("  "+line);
      for (const line of replyContrastLines(e.replyContrasts,e.currentInduction?.digest,e.remoteRules)) console.log("  "+line);
      for (const line of quantityLines(e,e.currentInduction?.digest)) console.log("  "+line);
      for (const line of offeredRecordLines(e,e.currentInduction?.digest)) console.log("  "+line);
      for (const line of claimRuleLines(e.claimContrast,e.currentInduction?.digest)) console.log("  "+line);
      for (const line of matchRuleLines(e.matchContrast,e.currentInduction?.digest)) console.log("  "+line);
    if (r.status==="analyzed") for (const line of terminalAmountLines(e,out)) console.log("  "+line);
    for (const line of textChoiceFull(e.textChoices)) console.log("  "+line);
    printRequestDates(e.requestDates);
    printTimers(e.currentTimers);
    printReplyWindows(e.replyWindows);
    printRenewals(e.currentRenewals);
    printTimerPaths(e.currentTimerPaths);
    printBoundaries(e.currentBoundaries,value);
    if (r.status==="analyzed") for (const line of correctionLines(e,out)) console.log("  "+line);
    if (r.status==="analyzed") for (const line of callerAmountLines(e,out)) console.log("  "+line);
    printInduction(e.currentInduction);
    for (const line of stateInputLines(e.currentInduction,e.currentExecutions,true)) console.log("  "+line);
    for (const line of assemblyMessages(e.currentExecutions?.textAssemblies)) console.log("  " + line);
    if (e.currentInduction?.status === "proved") printRanking(e.currentInduction.ranking);
    if (!stronger.length && e.callerStrategies?.status!=="disagreement" && e.currentExecutions?.status === "sampled") printLiveWork(e.currentExecutions.liveWork,e.currentInduction?.ranking);
  }
  if (e.current) printReleaseRisks(e.current, e.releaseWitnesses);
  printOwnership(e.ownership);
  if (agreed) printLossLookups(r.lossLookups ?? [], both);
  if (agreed) for (const line of ticketLookupLines(e.ticketLookups)) console.log("  " + line);
  if (e.ticketLookups?.error) console.log("  Two-ticket comparison unavailable.", e.ticketLookups.error);
  if (agreed) printAfterLoss(e.afterLoss,e.recovery,both);
  candidateExamples(e, both);
  if (!both && agreed) {
    describe(e.current ?? {}, r.connections ?? [], r.replyOrigins ?? [], e.currentExecutions?.separateReplyRules);
    printRecurrence(e.recurrence);
    printTimeoutLoops(e.timeoutLoops);
    for (const line of inputRangeLines(e.inputRanges,e.currentInduction?.digest)) console.log("  "+line);
    const intervals=launchIntervalLines(e);
    for (const line of intervals) console.log("  "+line);
    if (intervals.length) console.log("  Other arguments must be valid. Startup, guards and commit can still fail.");
    const ranges=e.launchIntervals;
    if (ranges?.status==="unverified") console.log("  Launch validation left open · "+ranges.error);
    else for (const row of ranges?.rows??[]) if (row.status==="open")
      console.log("  Launch validation left open · "+row.name+". "+row.reason);
    for (const line of openingLines(e.eventOpening,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of startRuleLines(e)) console.log("  "+line);
    for (const line of fixedAlarmLines(e.fixedAlarm,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of writerCompletionLines(e.writerCompletion,e.currentInduction?.digest,e.startRules)) console.log("  "+line);
    for (const line of callerActionLines(e.callerActions,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of deferralLines(e.callerDeferrals,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of optionLines(e.displayOptions,e.currentInduction?.digest)) console.log("  "+line);
    const openOptions=e.displayOptions?.rows.filter(row=>row.status==="open");
    if (openOptions?.length) console.log("  Optional view fields left open · "+openOptions.length+". First · "+
      openOptions[0].field+". "+openOptions[0].reason+".");
    for (const line of messagePairLines(e.messagePairs,e.currentInduction?.digest)) console.log("  "+line);
    const calculations=calculationLines(e.eventRules,e.currentInduction?.digest);
    if (calculations.length) {
      console.log("  Choices on committed events. saved is the prior payload. A queued request can still be cancelled.");
      for (const line of calculations) console.log("    "+line);
    }
    for (const line of eventCoverageLines(e,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of recordLines(e.recordMatches,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of eventRuleLines(e.eventRules,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of multipleLines(e.eventMultiple,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of alarmLines(e)) console.log("  "+line);
    for (const line of blockedReplyLines(e.blockedReplies,e.currentInduction?.digest)) console.log("  "+line);
    for (const line of earlyInputLines(e.earlyInputs,e.currentInduction?.digest,false)) console.log("  "+line);
    for (const line of repeatLines(e.repeatEntry,false)) console.log("  "+line);
  }
  printSamples(r, e, false);
  console.log("  Business requirements and actual recipients need separate checks.");
  if (out) console.log("  Evidence in "+out+"/report.json");
}
