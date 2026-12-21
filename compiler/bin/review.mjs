// Keep analysis, proofs and observed differences distinct. A sampled
// comparison without a difference can never pass the two-release check.
import { pairedAnswer } from "./model/paired-answer.mjs";
import { replyContrasts } from "./model/reply-contrasts.mjs";
import { terminalAmounts } from "./model/terminal-amounts.mjs";
import { receiptOrigins } from "./model/receipt-origin.mjs";
import { offeredOrders } from "./model/offered-record.mjs";
import { quantities } from "./model/quantity.mjs";
import { intervalMultiples } from "./model/interval-contrast-multiples.mjs";
import { singleContrasts } from "./model/single-contrasts.mjs";
import { earlyInputs } from "./model/early-inputs.mjs";
import { inputRanges } from "./model/input-ranges.mjs";
import { launchIntervals } from "./model/launch-intervals.mjs";
import { displayOptions } from "./model/display-options.mjs";
import { callerActions } from "./model/caller-action-run.mjs";
import { callerDeferrals } from "./model/caller-deferrals.mjs";
import { messagePairs } from "./model/event-message.mjs";
import { eventOpening } from "./model/event-opening.mjs";
import { eventCoverage } from "./model/event-coverage.mjs";
import { blockedAlarms } from "./model/blocked-alarm.mjs";
import { blockedReplies,checkedBlockedReplies } from "./model/blocked-reply.mjs";
import { checkedJointRefusals,eventMultiple } from "./model/event-multiple.mjs";
import { callerAmounts } from "./model/caller-amounts.mjs";
import { reviewCorrections } from "./model/corrections.mjs";
import { eventRules } from "./model/event-replay.mjs";
import { checkedRefusals } from "./model/event-refusal.mjs";
import { repeatEntry } from "./model/repeat-entry.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { batchRecovery } from "./model/batch-recovery.mjs";
import { recoveredAnswers } from "./model/answer-recovery.mjs";
import { answerFields } from "./model/answer-replay.mjs";
import { boundReplay } from "./model/bound-replay.mjs";
import { cutoffPair } from "./model/cutoff-pair.mjs";
import { issueCutoffs } from "./model/issue-cutoff.mjs";
import { numericUpdates } from "./model/numeric-updates.mjs";
import { textChoices } from "./model/text-choice.mjs";
import { scaleLaws } from "./model/scale-law.mjs";
import { displayCarry } from "./model/display-carry.mjs";
import { displayFields } from "./model/display-fields.mjs";
import { roundLaws } from "./model/round-law.mjs";
import { launchFields } from "./model/launch-fields.mjs";
import { fixedAlarm } from "./model/fixed-alarm.mjs";
import { startRules } from "./model/start-replay.mjs";
import { writerCompletion } from "./model/writer-completion.mjs";
import { recordMatches } from "./model/event-records.mjs";
import { followupAdmission } from "./model/followup-admission.mjs";
import { recordAgreement } from "./model/record-agreement.mjs";
import { requestRecords } from "./model/request-records.mjs";
import { readInfluence } from "./model/read-influence.mjs";
import { choiceLaws } from "./model/choice-law.mjs";
import { emptySlots } from "./model/empty-slots.mjs";
import { requestDates } from "./model/request-dates.mjs";
import { cutoffChanges } from "./model/issue-text.mjs";
import { timeoutLoops } from "./model/timeout-loops.mjs";
import { timerAlignment } from "./model/timer-alignment.mjs";
import { timerPaths } from "./model/timer-paths.mjs";
import { timerRenewal } from "./model/timer-renewal.mjs";
import { timerBoundaries } from "./model/timer-boundaries.mjs";
import { replyTaskReads } from "./model/reply-task-reads.mjs";
import { replyHelpers } from "./model/reply-helpers.mjs";
import { replyLocalReads } from "./model/reply-local-reads.mjs";
import { finalReads } from "./model/final-reads.mjs";
import { readSafety } from "./model/read-safety.mjs";
import { replyCoverage } from "./model/reply-coverage.mjs";
import { replyVariants } from "./model/reply-variants.mjs";
import { checkedRemoteRules,remoteRules } from "./model/remote-rules.mjs";
import { replyAssignments } from "./model/reply-assignments.mjs";
import { replyTables } from "./model/reply-table-run.mjs";
import { replyRegions } from "./model/reply-regions.mjs";
import { replyWindows } from "./model/reply-windows.mjs";
import { alignmentChanges, boundaryChanges } from "./model/timer-text.mjs";
import { sourcePair } from "./model/source-pair.mjs";
import { exchanges } from "./model/exchanges.mjs";
import { viewReplay } from "./model/view-replay.mjs";
import { expressionReplay } from "./model/expression-replay.mjs";
import { evaluationSummary } from "./model/evaluation-summary.mjs";
import { checkOpening,checkedClosure } from "./model/blocked-exits.mjs";
import { guardCalculations,includeRuleChecks } from "./model/guard-calculations.mjs";
import { workExclusion,checkedWorkExclusion } from "./model/work-exclusion.mjs";
import { callerStrategies,callerConflict } from "./model/caller-strategy.mjs";
import { eventStops,checkedEventStops } from "./model/event-stops.mjs";
import { deadlockReplay } from "./model/deadlock-replay.mjs";
import { declared, declarationChanges, commitDeclarations } from "./model/declared.mjs";
import { checkViolation } from "./model/invariant-replay.mjs";
import { inductionChanges, newPrerequisites } from "./model/induction-text.mjs";
import { workerCalls } from "./model/worker-calls.mjs";
import { watchingGuards } from "./model/guard-source.mjs";
import { CoverageError } from "./model/decision-coverage.mjs";
import { sourceFacts, recheckRequestLimits } from "./model/induction.mjs";
import { ticketRecovery } from "./model/ticket-answers.mjs";
import { recoveryEquations } from "./model/outgoing-recovery.mjs";
import { recoveryRequestLimits } from "./model/request-limit-recovery.mjs";
import { allRefused } from "./model/failure-guards.mjs";
import { crosscheck } from "./model/crosscheck.mjs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { requireThat, same } from "./model/load.mjs";
import { connections, originRows } from "./model/connections.mjs";
import { ticketLookups } from "./model/ticket-lookups.mjs";
import { lossLookups } from "./model/lost-replies.mjs";
import { retryHandoffs } from "./model/retry-handoffs.mjs";
import { afterRead } from "./model/after-read.mjs";
import { lossAnswerProof } from "./model/loss-answer-proof.mjs";
import { requestEchoes } from "./model/request-echoes.mjs";
import { receiptAsymmetry } from "./model/receipt-asymmetry.mjs";
import { receiptViews } from "./model/receipt-views.mjs";
import { receiptInterventions } from "./model/receipt-interventions.mjs";
import { reviewDirections } from "./model/request-direction-review.mjs";
import { reviewInfluence } from "./model/reply-influence-review.mjs";
import { afterLoss } from "./model/loss-review.mjs";
import { replayBatchIdle } from "./model/batch-idle.mjs";
import { batchAttempts } from "./model/batch-attempts.mjs";
import { batchControl } from "./model/batch-control.mjs";
import { writeBatches } from "./model/write-batches.mjs";
import { orderSamples } from "./model/order-samples.mjs";
import { reviewLoop } from "./model/recurrence.mjs";
import { receiptPaths } from "./model/receipt-paths.mjs";
import { writeSeeds, writeOutcomes } from "./model/write-outcomes.mjs";
import { repeatedCallers } from "./model/repeated-caller.mjs";
import { regressions } from "./model/regressions.mjs";
import { needsReleaseReplay, releaseWitnesses } from "./model/release-witness.mjs";
import { ownership } from "./model/ownership.mjs";
import { upgrade } from "./model/upgrade.mjs";
import { migrationHistory } from "./model/migration-history.mjs";
import { retainedValues } from "./model/validator-history.mjs";
import { guardsAtSource } from "./model/guard-at-source.mjs";
import { compareGuards } from "./model/guard-review.mjs";
import {comparePriorRequests,earlierRows} from "./model/prior-requests.mjs";
import {comparePriorReplies,earlierReplies} from "./model/prior-replies.mjs";
import { validatorEvidence } from "./model/validator-evidence.mjs";
import { decisions } from "./model/decisions.mjs";
import { brief } from "./model/brief.mjs";
import { displayProof } from "./model/display-proof.mjs";
import { printReview } from "./model/review-text.mjs";

const [compiler, ...args] = process.argv.slice(2);
const report = {
  schema: 1, status: "unverified", files: [], evidence: {}, changes: [],
  limits: [
    "Run on two fixed source trees. The first file is the baseline. One file alone is an inspection.",
    "Automatic graph facts concern one fresh instance under the printed model limits and default fairness. Data choices may be open.",
    "Candidate embedded claims have a separate bounded model when present. The baseline supplies declarations only. External policies and companion files need separate checks.",
    "A structural edit to a requirement or assumption can preserve its meaning. The fresh proof, comparison, recovery and upgrade samples retain executable rules.",
    "Connections show input origins and equal arguments within one fresh instance, assuming successful evaluation. They say nothing about who issued a value or what it authorizes.",
    "Loss lookups link reads directly triggered by missing write replies in the model. Same fields need not name the same resource. A crash example uses the sampled recipient.",
    "A pair holds one answer and any corresponding request constant, with executable guards. Other requests, recipient state or caller knowledge can differ.",
    "Differences can be intended. Losing a field match or a path restriction is evidence for review, not a business error.",
    "A compatible declaration and equal fresh decisions do not prove that old checkpoints upgrade correctly or that a recipient is honest.",
  ],
};
const exit = { analyzed: 0, preserved: 0, invalid: 1, changed: 1, incompatible: 1, review: 1, failed: 1, unverified: 2 };
let out, temporary;

function check(name, command, params) {
  const options = [...params, "--json"];
  if (command === "verify" || (out && command !== "compat")) options.push("--out", join(out ?? temporary, name));
  const r = spawnSync(compiler, [command, ...options], { encoding: "utf8", timeout: 180000, maxBuffer: 128 * 1024 * 1024 });
  if (r.error) throw r.error;
  requireThat(!r.signal, command + " stopped with " + r.signal);
  let result;
  try { result = JSON.parse(r.stdout); }
  catch { throw Error(command + " returned no readable report. " + r.stderr.slice(0, 300)); }
  const pass = { compat: "compatible", refine: "proved", compare: "sampled", verify: "analyzed", recover: "sampled" };
  const passed = command === "__review-declared" ? ["bounded", "no-claims", "inventory"].includes(result.status)
    : command === "verify" && params.includes("--core") ? result.status === "met"
    : result.status === pass[command];
  requireThat(typeof result.status === "string" && (r.status === 0) === passed,
    command + " returned an inconsistent status");
  report.evidence[name] = result;
  return result;
}

async function checkBatch(name,file,dir) {
  const e = report.evidence;
  const batch = await writeBatches(compiler,file,e[name+"Induction"]?.digest);
  e[name==="current" ? "writeBatches" : "previousWriteBatches"] = batch;
  if (batch.status==="explored") batch.control = await batchControl(compiler,file,batch);
  if (batch.control?.status==="proved") batch.attempts = batchAttempts(batch,out && dir);
  if (batch.attempts?.status==="idle") batch.attempts.execution = await replayBatchIdle(compiler,file,batch);
  return batch;
}

async function inspect(name, file, observeWrite, peer) {
  const result = check(name, "verify", [file, "--automatic"]);
  if (result.status === "invalid") return;
  if (declared(check, name, file, result.automatic)?.status === "invalid") return;
  const dir = join(out ?? temporary, name);
  const facts = sourceFacts(compiler, file, out && dir);
  report.evidence[name + "Induction"] = facts;
  if (name==="current" && result.commitChecks?.length) {
    const checks = check("currentChecks","verify",[file,"--core",
      ...result.commitChecks.flatMap(c=>["--require","check/"+c.name])]);
    if (checks.status==="met") requireThat(facts.digest===checks.subjects[0].program &&
      same(checks.subjects[0].commitChecks,result.commitChecks),"Commit checks changed during review");
  }
  const answers = name==="current" && facts.digest ? await answerFields(compiler,file,facts.digest,out && dir) : undefined;
  if (answers) report.evidence.currentAnswers = answers;
  const rules = name==="current" && report.files.length===1 && facts.digest ?
    await eventRules(compiler,file,facts.digest,out && dir,{direct:true,peer}) : undefined;
  const start = name==="current" && report.files.length===1 && facts.digest ?
    await startRules(compiler,file,facts.digest,out && dir,{direct:true,peer}) : undefined;
  const ordered = result.projection?.batchCapacity ? await checkBatch(name,file,dir) : undefined;
  if (result.status === "analyzed") {
    const paths = start ? {eventRules:rules,startRules:start} : rules;
    const runs = await crosscheck(compiler, file, dir, undefined, facts, out && dir, observeWrite, answers, ordered?.control, paths);
    if (runs.disagreement?.check === "induction") facts.status = "contradicted";
    if (runs.disagreement?.check === "ranking") facts.ranking.status = "contradicted";
    report.evidence[name + "Executions"] = runs;
    if (facts.digest && runs.program?.digest && facts.digest !== runs.program.digest) {
      facts.status = "unverified";
      facts.error = "Program changed since source induction";
      return;
    }
  }
  const consistent = facts.digest && facts.status !== "contradicted" &&
    report.evidence[name + "Executions"]?.status !== "disagreement";
  if (consistent) {
    const cutoffs = await issueCutoffs(compiler,file,facts.digest,out && dir);
    if (cutoffs) report.evidence[name + "Cutoffs"] = cutoffs;
    if (name === "current" && report.files.length === 1 && cutoffs?.sends?.length) {
      const dates = await requestDates(compiler,file,facts.digest,out && dir);
      if (dates) report.evidence.requestDates = dates;
    }
    const timers = await timerAlignment(compiler,file,facts.digest,out && dir);
    if (timers) {
      report.evidence[name + "Timers"] = timers;
      const boundaries = await timerBoundaries(compiler,file,timers,out && dir);
      if (boundaries) report.evidence[name + "Boundaries"] = boundaries;
      if (name==="current" && timers.timers?.length) {
        if (report.files.length === 1) {
          const windows = await replyWindows(compiler,file,timers,out && dir);
          if (windows) report.evidence.replyWindows = windows;
        }
        report.evidence.currentRenewals = await timerRenewal(compiler,file,facts.digest,out && dir);
        report.evidence.currentTimerPaths = await timerPaths(compiler,file,facts.digest,out && dir);
      }
    }
  }
  if (name === "current" && consistent) {
    const domain = await guardsAtSource(compiler,file,report.evidence.currentExecutions?.program,out && dir);
    if (domain) report.evidence.guardDomain = domain;
    if (report.files.length===1) {
      const early = await earlyInputs(compiler,file,facts.digest);
      if (early) report.evidence.earlyInputs = early;
      if (rules) report.evidence.eventRules = rules;
      const messages = await messagePairs(compiler,file,facts.digest,rules);
      if (messages) report.evidence.messagePairs = messages;
      const multiple = await eventMultiple(compiler,file,facts.digest,out && dir);
      if (multiple) {
        report.evidence.eventMultiple = multiple;
        const alarms = await blockedAlarms(compiler,file,facts.digest,multiple,out && dir);
        if (alarms) report.evidence.blockedAlarms = alarms;
      }
      // A matching answer can pass validation and still roll back on
      // a mandatory outgoing request. No grouped caller is required.
      if (report.evidence.currentExecutions?.program?.ignoredEnforcements!==0) {
        const refused=await blockedReplies(compiler,file,facts.digest,out && dir);
        if (refused) report.evidence.blockedReplies=refused;
      }
      const handlers = await eventCoverage(compiler,file,facts.digest,report.evidence);
      if (handlers) report.evidence.eventCoverage = handlers;
      const tuples=await recordMatches(compiler,file,facts.digest,report.evidence,out && dir);
      if (tuples) report.evidence.recordMatches=tuples;
      const reads = await readSafety(compiler,file,facts.digest,out && dir);
      if (reads) report.evidence.readSafety = reads;
      const intervals = await launchIntervals(compiler,file,facts.digest,out && dir);
      if (intervals) report.evidence.launchIntervals = intervals;
      const numeric = await inputRanges(compiler,file,facts.digest,out && dir);
      if (numeric) report.evidence.inputRanges = numeric;
      const opening = await eventOpening(compiler,file,facts.digest,report.evidence,out && dir);
      if (opening) report.evidence.eventOpening = opening;
      const options = displayOptions(compiler,file,facts.digest,result.projection);
      if (options) report.evidence.displayOptions = options;
      const shown = await displayFields(compiler,file,facts.digest,result.projection,out && dir);
      if (shown) report.evidence.displayFields = shown;
      const carry = await displayCarry(compiler,file,facts.digest,out && dir);
      if (carry) report.evidence.displayCarry = carry;
      const tables = await replyTables(compiler,file,facts.digest,result.projection,out && dir,peer,rules);
      if (tables) report.evidence.replyTables = tables;
      const remote = await remoteRules(compiler,file,facts.digest,out && dir,report.evidence,peer);
      if (remote) report.evidence.remoteRules = remote;
      const contrast=await replyContrasts(compiler,file,facts.digest,remote);
      if (contrast) report.evidence.replyContrasts=contrast;
      const origins=await receiptOrigins(compiler,file,facts.digest,report.evidence,out && dir);
      if (origins) report.evidence.receiptOrigins=origins;
      const amounts=await quantities(compiler,file,facts.digest,report.evidence,out && dir);
      if (amounts) report.evidence.quantities=amounts;
      const followups = await followupAdmission(compiler,file,facts.digest,out && dir,remote,peer);
      if (followups) report.evidence.followupAdmission = followups;
      const agreement = await recordAgreement(compiler,file,facts.digest,report.evidence,out && dir);
      if (agreement) report.evidence.recordAgreement = agreement;
      const saved = await replyAssignments(compiler,file,facts.digest,result.projection,tables,out && dir);
      if (saved) report.evidence.replyAssignments = saved;
      const finals=await finalReads(compiler,file,facts.digest,report.evidence);
      if (finals) report.evidence.finalReads=finals;
      const variants = await replyVariants(compiler,file,facts.digest,result.projection,out && dir);
      if (variants) report.evidence.replyVariants = variants;
      const taskReads = await replyTaskReads(compiler,file,facts.digest,result.projection,out && dir,peer);
      if (taskReads) report.evidence.replyTaskReads = taskReads;
      const helperReads = await replyHelpers(compiler,file,facts.digest,out && dir);
      if (helperReads) report.evidence.replyHelpers = helperReads;
      const localReads = await replyLocalReads(compiler,file,facts.digest,result.projection,out && dir,peer);
      if (localReads) report.evidence.replyLocalReads = localReads;
      const coverage = await replyCoverage(compiler,file,facts.digest,report.evidence);
      if (coverage) report.evidence.replyCoverage = coverage;
      const actions = await callerActions(compiler,file,facts.digest,result.projection,rules,out && dir,tables);
      if (actions) report.evidence.callerActions = actions;
      if (start) report.evidence.startRules = start;
      for (const {key,check,afterOwnership} of singleContrasts) {
        if (afterOwnership) continue;
        const comparison=await check(compiler,file,facts.digest,report.evidence,out && dir);
        if (comparison) report.evidence[key+"Contrast"]=comparison;
      }
      const orders=await offeredOrders(compiler,file,facts.digest,report.evidence,out && dir);
      if (orders) report.evidence.offeredRecords=orders;
      if (actions?.status!=="proved") {
        const direct = await callerDeferrals(compiler,file,facts.digest);
        if (direct) report.evidence.callerDeferrals = direct;
      }
      const regions = replyRegions(compiler,file,facts.digest,out && dir);
      if (regions) report.evidence.replyRegions = regions;
      const updates = await numericUpdates(compiler,file,facts.digest,out && dir);
      if (updates) report.evidence.numericUpdates = updates;
      const text = await textChoices(compiler,file,facts.digest,out && dir);
      if (text) report.evidence.textChoices = text;
      const scaling = await scaleLaws(compiler,file,facts.digest,out && dir);
      if (scaling) report.evidence.scaling = scaling;
      const rounding = await roundLaws(compiler,file,facts.digest,out && dir);
      if (rounding) report.evidence.rounding = rounding;
      const multiples = await intervalMultiples(compiler,file,facts.digest,report.evidence,out && dir);
      if (multiples) report.evidence.intervalMultiples = multiples;
      const launch = await launchFields(compiler,file,facts);
      if (launch) report.evidence.launchFields = launch;
      const alarm=await fixedAlarm(compiler,file,facts.digest,report.evidence,out && dir);
      if (alarm) report.evidence.fixedAlarm=alarm;
      if (start?.claim?.assignment) {
        report.evidence.writerCompletion = await writerCompletion(compiler,file,facts.digest,report.evidence,peer);
      }
      const records = await requestRecords(compiler,file,facts);
      if (records) report.evidence.requestRecords = records;
      const choices = await choiceLaws(compiler,file,facts.digest,out && dir);
      if (choices) report.evidence.choices = choices;
      if (!facts.requests || facts.requests.some(c=>c.kind==="read" && (c.upperBound==null || c.upperBound>1))) {
        const traces = choices?.rows.flatMap(r=>r.examples?.map(x=>x.runs[0].trace) ?? []);
        const influence = await readInfluence(compiler,file,facts.digest,traces);
        if (influence) report.evidence.readInfluence = influence;
      }
      const empty = emptySlots(facts,report.evidence.replyWindows,choices);
      if (empty) report.evidence.emptySlots = empty;
    }
    if (report.files.length===1 && report.evidence.currentExecutions?.status==="sampled" &&
        facts.ranking?.steps?.some(s=>s.from===s.to && s.possibleSends?.includes(s.event.split("::")[0]))) {
      const visits = await repeatEntry(compiler,file,facts.digest,out && dir);
      if (visits) report.evidence.repeatEntry = visits;
    }
    const retries = await timeoutLoops(compiler,file,facts.digest);
    if (retries) report.evidence.timeoutLoops = retries;
    const samples = report.evidence.currentExecutions?.authorityPairs?.pairs;
    const fields = await exchanges(compiler, file, facts.digest, out && dir, { samples, remoteRules:report.evidence.remoteRules });
    if (fields) report.evidence.currentExchanges = fields;
  }
  const expressions = await expressionReplay(compiler, file, facts, out && dir);
  if (expressions) report.evidence[name + "Expressions"] = expressions;
  const decisions=evaluationSummary(facts,expressions);
  const count=report.evidence[name+"Contract"]?.runtimeChecks?.length??0;
  const checks=count && decisions.digest ?
    await guardCalculations(compiler,file,decisions.digest,out && dir,count,facts):undefined;
  const evaluations=includeRuleChecks(decisions,checks,count);
  report.evidence[name+"Evaluations"]=evaluations;
  if (evaluations.status==="failed" && !expressions?.firstFailure)
    report.evidence[name+"Expressions"]={...checks.replay,priorSearch:expressions};
  if (consistent && name==="current" && report.files.length===1) {
    const exits=await checkOpening(compiler,file,facts,out && dir);
    if (exits) report.evidence.openingExits=exits;
  }
  const views = await viewReplay(compiler, file, facts, out && dir);
  if (views) report.evidence[name + "Views"] = views;
}

async function review(files, recover, peer) {
  const e = report.evidence;
  const both = files.length === 2;
  const candidate = files.at(-1);
  if (both) {
    check("compatibility", "compat", files);
    if (e.compatibility.status === "invalid") return "invalid";
  }
  const writes = writeSeeds();
  await inspect("current", candidate, writes.observe, peer);
  if (e.current.status === "invalid" || e.currentContract?.status === "invalid") return "invalid";
  if (e.readInfluence?.status==="disagreement") {
    report.error = e.readInfluence.error;
    return "failed";
  }
  try { checkViolation(e.currentContract, e.currentInduction?.digest); }
  catch (error) { report.error = error.message; return "failed"; }
  if (e.current.status === "counterexample") {
    const x = e.writeBatches?.attempts?.execution;
    if (e.current.projection?.batchCapacity && x?.status==="replayed") {
      // Timeouts can coincide. A restart can retire several claims.
      // Keep the automatic path and the marked-attempt path separate.
      const path = e.current.trace;
      const exact = path.length===x.trace.length && path.every((step,i)=>
        step.state===x.trace[i].state && step.event===x.trace[i].event &&
        (!i || (step.batchPosition===x.choices[i-1].slot+1 &&
          step.action.startsWith("IgnoreReply_")===x.trace[i].ignored)));
      e.deadlock = exact ? {...x,samePath:true} : {status:"unreplayed",
        reason:"SQLite confirmed a stop on a different ordered path."};
    } else {
      e.deadlock = await deadlockReplay(compiler, candidate, e.current,
        { facts:e.currentInduction, out:out && join(out,"current") });
    }
    if (e.deadlock && e.deadlock.status !== "replayed" && x?.status!=="replayed") {
      const digest=e.currentInduction?.digest;
      if (!both && digest) {
        const stops=await eventStops(compiler,candidate,digest,e);
        if (stops) e.eventStops=stops;
      }
      if (!checkedEventStops(e,digest).length) report.blocked = e.deadlock.status === "caller-wait"
        ? "SQLite still accepts caller inputs at the end of the model path."
        : "The model's deadlock has no confirmed SQLite replay.";
    }
  }
  // A structural claim is independent of any particular model trace.
  // A remaining handler need not accept a single input or ever commit.
  const work=e.currentExecutions?.liveWork, digest=e.currentInduction?.digest;
  if (!both && digest && (work?.coverage==="open" ||
      e.deadlock && e.deadlock.status!=="replayed" && !e.current.assumptions?.length)) {
    e.workExclusion=await workExclusion(compiler,candidate,digest,out && join(out,"current"),work);
    const checked=checkedWorkExclusion(e.workExclusion,digest);
    if (checked && (checkedEventStops(e,digest).length ||
        checked.coverage==="active" && e.deadlock?.status==="caller-wait")) {
      report.error="The fresh work proof disagrees with a replayed SQLite wait.";
      return "failed";
    }
  }
  if (!both && digest && (work?.coverage==="caller" || !work && e.deadlock?.status==="caller-wait")) {
    const proof=await callerStrategies(compiler,candidate,digest,work,out && join(out,"current"));
    if (proof) e.callerStrategies=proof;
    const conflict=callerConflict(proof,digest,work);
    if (conflict) {
      report.error="A caller action contradicts a proved closed wait in "+conflict+".";
      e.callerStrategies={status:"disagreement",digest,error:report.error};
      return "failed";
    }
  }
  const model = e.current.automatic;
  if (model?.conditionalProgress?.activeLoopWithBoth) {
    e.recurrence = await reviewLoop(compiler, candidate, e.current);
  }
  if (model?.timers.length || model?.operations.some(o => o.maxPending > 1) ||
      model?.operations.filter(o => !o.local).length > 1 || e.current.diagnostics.some(d => ["E0807", "E0804"].includes(d.code))) {
    e.orders = await orderSamples(compiler, candidate, out && join(out,"current"));
  }
  // A narrower decision check cannot lift E0804. An internal
  // disagreement between projections is a failure of the review.
  if (e.current.diagnostics.some(d=>d.code==="E0804")) {
    await checkBatch("current",candidate,join(out ?? temporary,"current"));
  }
  if (e.writeBatches) {
    const batch = e.writeBatches;
    const conflict = [batch,batch.control,batch.attempts,batch.attempts?.execution].find(c=>c?.status==="disagreement");
    if (conflict) {
      report.error = conflict.reason;
      return "failed";
    }
  }
  if (e.currentExecutions?.status === "sampled") {
    e.repeatedCallers = await repeatedCallers(compiler, candidate, e.current, e.currentExecutions.program.digest);
    e.writeOutcomes = await writeOutcomes(compiler,candidate,e.currentExecutions.program.digest,writes);
  }
  report.connections = connections(e.current);
  report.replyOrigins = originRows(e.current);
  // This source question can still be answered when TLC cannot model
  // simultaneous writes or some other path has failed.
  if (e.current.requestSources?.releases?.some(needsReleaseReplay)) {
    e.releaseWitnesses = await releaseWitnesses(compiler, candidate, e.current);
  }
  if (e.current.requestSources?.releases?.length) {
    const digest = e.currentExecutions?.program?.digest ?? e.currentInduction?.digest;
    e.ownership = await ownership(compiler, candidate, e.current, digest);
    if (e.ownership?.status === "disagreement") {
      report.error = e.ownership.error;
      return "failed";
    }
    // These histories require the independent handle observation.
    if (!both && e.currentInduction?.digest===digest) {
      for (const {key,check,afterOwnership} of singleContrasts) if (afterOwnership) {
        const comparison=await check(compiler,candidate,digest,e);
        if (comparison) e[key+"Contrast"]=comparison;
      }
    }
  }
  if (both) {
    await inspect("previous", files[0]);
    if (e.previous.status === "invalid" || e.previousContract?.status === "invalid") return "invalid";
    const changes = inductionChanges(e.previousInduction,e.currentInduction);
    const retry = recheckRequestLimits(compiler,candidate,e.currentInduction.digest,changes,out && join(out,"current"));
    if (retry) e.recheckedRequestLimits = retry;
    report.changes = [
      ...declarationChanges(e.previousContract, e.currentContract),
      ...declarationChanges(commitDeclarations(e.previous),commitDeclarations(e.current)),
      ...cutoffChanges(e.previousCutoffs, e.currentCutoffs),
      ...alignmentChanges(e.previousTimers, e.currentTimers),
      ...boundaryChanges(e.previousBoundaries, e.currentBoundaries),
      ...regressions(e.previous, e.current),
      ...changes.filter(c => c.kind !== "request-limit" || retry?.status !== "proved" ||
        !retry.rows.some(r => r.operation === c.subject && r.field === c.field && r.facts.some(f => same(f,c.fact)))),
      ...newPrerequisites(e.previousInduction, e.currentInduction),
    ];
    check("proof", "refine", files);
    const validators = await validatorEvidence(compiler, files, e, out);
    if (validators) {
      e.validators = validators;
      const histories = await retainedValues(compiler, files, validators);
      if (histories) e.validatorHistories = histories;
    }
    await compareGuards(compiler,files,e,out);
    await comparePriorRequests(compiler,files,e,out,peer);
    await comparePriorReplies(compiler,files,e,out,peer);
    // Reproduce a behavior change even outside the proof fragment.
    if (e.proof.status === "unverified") check("search", "compare", [...files, "--enforced"]);
    const replay = await boundReplay(compiler, files, e);
    if (replay) e.boundReplay = replay;
    const cutoffs = await cutoffPair(compiler,files,e);
    if (cutoffs) e.cutoffPair = cutoffs;
    if (cutoffs?.status==="disagreement" || (cutoffs?.status==="changed" && e.proof.status==="proved")) {
      report.error = cutoffs.error ?? "Timed SQLite counts contradict the fresh equivalence proof.";
      return "failed";
    }
    const pair = await sourcePair(compiler, files, e);
    if (pair) e.sourceReplay = pair;
    const [from, to] = e.compatibility.versions;
    if (e.compatibility.status === "compatible" && from !== to) {
      e.upgrade = await upgrade(compiler, files);
      const history = await migrationHistory(compiler,files,e);
      if (history) e.migrationHistory = history;
    }
  }
  if (recover) {
    check("recovery", "recover", [candidate, ...(peer === undefined ? [] : ["--peer", peer])]);
    if (e.recovery.local) e.batchRecovery = await batchRecovery(compiler, e.recovery);
    e.recoveryEquations = recoveryEquations(e.currentInduction, e.recovery);
    e.recoveryRequestLimits = recoveryRequestLimits(e.currentInduction, e.recovery);
    if (e.recoveryRequestLimits?.status === "disagreement") {
      e.currentInduction.status = "contradicted";
      e.currentEvaluations=evaluationSummary(e.currentInduction,e.currentExpressions);
    }
    e.ticketRecovery = ticketRecovery(e.currentExecutions, e.recovery);
    recoveredAnswers(e.currentAnswers,e.recovery);
  }
  if (e.currentExecutions?.status !== "disagreement") {
    e.afterLoss = afterLoss(compiler,candidate,e.currentInduction,e.recovery,out && join(out,"current"));
    if (e.afterLoss?.status === "disagreement") {
      report.error = "A recovered request contradicts a proved field equality after a missing write reply.";
      return "failed";
    }
  }
  if (e.currentExecutions?.status === "sampled") {
    e.receiptPaths = await receiptPaths(compiler,candidate,e.currentExecutions.program.digest,writes,e.afterLoss,
      out && join(out,"current"));
    e.reopenedReceipts = await receiptPaths(compiler,candidate,e.currentExecutions.program.digest,writes,e.afterLoss,
      out && join(out,"current"),"UncertainCrash");
    if ([e.receiptPaths,e.reopenedReceipts].some(x=>x?.status === "disagreement")) {
      report.error = "The same receipt in SQLite contradicts a proved terminal equality.";
      return "failed";
    }
  }
  if (!both && e.currentExecutions?.status==="sampled") {
    const losses=await lossAnswerProof(compiler,candidate,e,out && join(out,"current"));
    if (losses) e.lossAnswers=losses;
    const terminal=await terminalAmounts(compiler,candidate,e,out && join(out,"current"));
    if (terminal) e.terminalAmounts=terminal;
    if (terminal?.status==="disagreement") {
      report.error=terminal.error;
      return "failed";
    }
    const requests=e.currentInduction?.requests;
    if (!requests || requests.some(r=>r.kind==="read")) {
      const echoes=await requestEchoes(compiler,candidate,e.currentExecutions.program.digest,out && join(out,"current"));
      if (echoes) {
        e.requestEchoes=echoes;
        e.replyInfluence=await reviewInfluence(compiler,candidate,e,out && join(out,"current"));
      }
    }
    const asymmetry=await receiptAsymmetry(compiler,candidate,e.currentInduction);
    if (asymmetry) e.receiptAsymmetry=asymmetry;
    const displays=await receiptViews(compiler,candidate,e,out && join(out,"current"));
    if (displays) e.receiptViews=displays;
    const interventions=await receiptInterventions(compiler,candidate,e,out && join(out,"current"));
    if (interventions) e.receiptInterventions=interventions;
    const amounts=await reviewDirections(compiler,candidate,e,out);
    if (amounts) e.requestDirections=amounts;
    const retries = await retryHandoffs(compiler,candidate,e.currentExecutions.program.digest,writes);
    if (retries) e.retryHandoffs = retries;
    if (retries?.status==="disagreement") {
      report.error = retries.error;
      return "failed";
    }
    const revisions=await reviewCorrections(compiler,candidate,e,out && join(out,"current"));
    if (revisions) e.corrections=revisions;
    if (revisions?.status==="disagreement") {
      report.error=revisions.error;
      return "failed";
    }
    const selected=await callerAmounts(compiler,candidate,e,out && join(out,"current"));
    if (selected) e.callerAmounts=selected;
    if (selected?.status==="disagreement") {
      report.error=selected.error;
      return "failed";
    }
    const follow = await afterRead(compiler,candidate,e,out && join(out,"current"));
    if (follow) e.afterRead = follow;
    if (follow?.status==="disagreement") {
      report.error = follow.error;
      return "failed";
    }
  }
  report.lossLookups = lossLookups(e.current, e.recovery);
  if (!both && e.currentExecutions?.status === "sampled" && report.lossLookups.length) {
    const pairs = await ticketLookups(compiler,candidate,e.currentExecutions.program.digest,writes,report.lossLookups);
    if (pairs) e.ticketLookups = pairs;
  }
  if (report.lossLookups.some(row => row.links.some(l => l.relation === "same-term" && l.example?.equal === false))) {
    report.error = "A recovered request contradicts the source comparison.";
    return "failed";
  }
  if ([e.currentCutoffs,e.previousCutoffs].some(x => x?.status === "disagreement")) {
    report.error = "A request in SQLite disagrees with the dispatch cutoff analysis.";
    return "failed";
  }
  if (e.numericUpdates?.status==="disagreement") {
    report.error = e.numericUpdates.disagreement;
    return "failed";
  }
  if (e.textChoices?.status==="disagreement") {
    report.error = e.textChoices.error;
    return "failed";
  }
  if (e.scaling?.status==="disagreement") {
    report.error = e.scaling.error;
    return "failed";
  }
  for (const check of [e.replyVariants,e.replyTaskReads,e.replyHelpers,e.replyLocalReads,
    e.replyCoverage,e.replyAssignments,e.replyTables,e.lossAnswers,e.requestEchoes,e.replyInfluence,e.requestDirections,e.receiptAsymmetry,e.receiptViews,e.receiptInterventions,e.remoteRules,e.followupAdmission,e.eventRules,e.eventMultiple,e.blockedAlarms,e.blockedReplies,e.eventStops,e.workExclusion,e.callerStrategies,e.messagePairs,e.eventCoverage,
    e.launchIntervals,e.replyContrasts,e.receiptOrigins,e.quantities,e.offeredRecords,e.intervalMultiples,e.eventOpening,e.readSafety,e.inputRanges,e.writerCompletion,e.recordMatches,e.recordAgreement,e.fixedAlarm,e.finalReads,
    ...singleContrasts.map(({key})=>e[key+"Contrast"])]) {
    if (check?.status==="disagreement") {
      report.error = check.error;
      return "failed";
    }
  }
  const remotePeer=checkedRemoteRules(e.remoteRules,e.currentInduction?.digest)[0]?.claim.peer;
  if (remotePeer && ([e.eventRules?.writer,e.replyTaskReads?.writer,e.replyCoverage?.writer,e.recovery?.local?.writer?.compiled]
    .some(x=>x && x!==remotePeer.writer) || [e.startRules?.claim?.assignment?.caller,e.recovery?.local?.task?.compiled]
    .some(x=>x && x!==remotePeer.task))) {
    report.error = "The remote decision and the other checks used different paired builds.";
    return "failed";
  }
  if (e.eventRules?.writer && [e.replyTaskReads?.writer,e.replyCoverage?.writer,e.recovery?.local?.writer?.compiled]
      .some(writer=>writer && writer!==e.eventRules.writer)) {
    report.error = "The terminal event and the task review used different Writer builds.";
    return "failed";
  }
  if (e.startRules?.claim?.assignment && e.recovery?.local?.task &&
      e.startRules.claim.assignment.caller!==e.recovery.local.task.compiled) {
    report.error = "Recovery and the Writer review used different caller builds.";
    return "failed";
  }
  if (e.replyCoverage?.writer && e.recovery?.local?.writer &&
      e.replyCoverage.writer!==e.recovery.local.writer.compiled) {
    report.error = "Recovery and the caller review used different Writer builds.";
    return "failed";
  }
  // A lost input can fail both the specific before/after replay and
  // the broader dispatch inventory. Keep the narrower diagnosis first.
  for (const table of [e.callerActions,e.earlyInputs,e.callerDeferrals]) if (table?.status==="disagreement") {
    report.error = table.error;
    return "failed";
  }
  if (e.displayCarry?.status==="disagreement") {
    report.error = e.displayCarry.error;
    return "failed";
  }
  if (e.displayFields?.status==="disagreement") {
    report.error = e.displayFields.error;
    return "failed";
  }
  if (e.rounding?.status==="disagreement") {
    report.error = e.rounding.error;
    return "failed";
  }
  if (e.startRules?.status==="disagreement") {
    report.error = e.startRules.error;
    return "failed";
  }
  if (e.launchFields?.status==="disagreement") {
    report.error = e.launchFields.error;
    return "failed";
  }
  if (e.requestRecords?.status==="disagreement") {
    report.error = e.requestRecords.disagreement.error;
    return "failed";
  }
  if (e.choices?.status==="disagreement" || e.emptySlots?.status==="disagreement") {
    report.error = "A decision in SQLite contradicted the selection or empty slot check.";
    return "failed";
  }
  if (e.requestDates?.status === "disagreement") {
    report.error = "The paused SQLite handoff contradicted the request date analysis.";
    return "failed";
  }
  if ([e.currentBoundaries,e.previousBoundaries].some(x => x?.status === "disagreement")) {
    report.error = "The SQLite handler selected a state excluded by the clock comparison.";
    return "failed";
  }
  if (e.replyWindows?.status === "disagreement") {
    report.error = "The committed reply contradicted a source clock comparison.";
    return "failed";
  }
  if ([e.currentTimers,e.previousTimers].some(x => x?.status === "disagreement")) {
    report.error = "The active timer or its saved instant disagrees with the decision analysis.";
    return "failed";
  }
  if (e.repeatEntry?.status === "disagreement") {
    report.error = e.repeatEntry.error;
    return "failed";
  }
  if (e.timeoutLoops?.status === "disagreement") {
    report.error = e.timeoutLoops.disagreement.error;
    return "failed";
  }
  if (e.currentRenewals?.status === "disagreement" || e.currentTimerPaths?.status === "disagreement") {
    report.error = "SQLite and the timer renewal analysis disagree.";
    return "failed";
  }
  if (e.currentAnswers?.status === "disagreement") {
    report.error = e.currentAnswers.disagreement.error ?? "A request and reply in SQLite contradict a source comparison.";
    return "failed";
  }
  if (e.currentExchanges?.status === "disagreement") {
    report.error = e.currentExchanges.tokenWrites?.error ?? e.currentExchanges.tokenPairs?.error ?? e.currentExchanges.requestComparisons?.error ?? "A claimed write field equality disagrees with SQLite.";
    return "failed";
  }
  if (e.guardDomain?.status === "disagreement") {
    report.error = e.guardDomain.error;
    return "failed";
  }
  if (e.guardProvenance?.status === "disagreement") {
    report.error = e.guardProvenance.error;
    return "failed";
  }
  if (e.guardAdmission?.status === "disagreement") {
    report.error = "The generated exchange guard contradicts its model.";
    return "failed";
  }
  if (e.validators?.status === "disagreement") {
    report.error = "A validator model disagrees with a generated validator or public input.";
    return "failed";
  }
  const replies=earlierReplies(e);
  if (e.priorReplies?.status==="disagreement" || e.priorReplies?.status==="analyzed" && !replies.length) {
    report.error=e.priorReplies?.error??"Earlier reply checks disagree with the release evidence.";
    return "failed";
  }
  const earlier=earlierRows(e);
  if (e.priorRequests?.status==="disagreement" ||
      (e.priorRequests?.status==="analyzed" && !earlier.length) ||
      (e.priorRequests?.writer && e.recovery?.local?.writer && e.priorRequests.writer!==e.recovery.local.writer.compiled) ||
      (e.priorRequests?.caller && e.recovery?.local?.task && e.priorRequests.caller!==e.recovery.local.task.compiled) ||
      (earlier.some(r=>r.status==="refused") && e.proof?.status==="proved")) {
    report.error=e.priorRequests?.error??"The earlier request checks disagree with the release evidence.";
    return "failed";
  }
  const changedCount = e.boundReplay?.trials.some(t => t.status === "changed");
  if (e.boundReplay?.status === "disagreement" || (changedCount && e.proof?.status === "proved")) {
    report.error = "The SQLite replay disagrees with a reported bound or equivalence proof.";
    return "failed";
  }
  const runs = both ? [e.currentExecutions, e.previousExecutions] : [e.currentExecutions];
  const failure = e.current.status === "counterexample" && (!e.deadlock || e.deadlock.status === "replayed");
  const claimed = e.currentContract?.witnesses?.some(w => w.sourceCheck?.status === "refuted") ||
    (e.currentContract?.status === "counterexample" && e.currentContract.claims.some(c => c.status === "violated"));
  if (e.recovery?.status === "failed" || e.batchRecovery?.status === "failed" ||
      e.recoveryEquations?.status === "disagreement" || e.recoveryRequestLimits?.status === "disagreement" ||
      failure || claimed || checkedEventStops(e,e.currentInduction?.digest).length ||
      e.writerCompletion?.status==="blocked" ||
      e.writeBatches?.attempts?.execution?.status==="replayed" ||
      e.currentExpressions?.status === "failed" || e.previousExpressions?.status === "failed" ||
      e.currentViews?.status === "failed" || e.previousViews?.status === "failed" ||
      runs.some(r => r?.status === "disagreement" || (r?.status === "failed" && !allRefused(r)))) return "failed";
  // An open or contradictory queue experiment cannot promote a
  // previously unsupported overlapping machine to a successful review.
  for (const side of both ? ["current","previous"] : ["current"]) {
    if (!e[side]?.projection?.batchCapacity) continue;
    const b = side==="current" ? e.writeBatches : e.previousWriteBatches;
    if ([b,b?.control,b?.attempts,b?.attempts?.execution].some(x=>x?.status==="disagreement")) return "failed";
    if (b?.attempts?.status!=="checked" || e[side+"Executions"]?.ordered?.status!=="matched")
      return "unverified";
  }
  if (e.compatibility?.status === "incompatible") return "incompatible";
  if (e.cutoffPair?.status === "changed") return "changed";
  if (earlier.some(r=>r.status==="refused" && r.example.baseline)) return "changed";
  if (e.guardHistories?.status === "changed" || e.validatorHistories?.status === "changed" || e.migrationHistory?.status === "changed" || changedCount || e.sourceReplay?.change || e.proof?.status === "changed" || e.search?.status === "changed" || e.upgrade?.status === "changed") return "changed";
  // The equivalence proof still belongs in the report. Even equal
  // releases can have no possible successful fresh launch.
  if (e.guardDomain?.status==="analyzed" && e.guardDomain.blockedStart) return "failed";
  // A program can depend on a rule to reject the input that failed
  // in exploration. Keep the nonzero CI exit and name the refusal.
  if (runs.some(allRefused)) return "review";
  if (runs.some(r => r?.status !== "sampled") || e.current.status !== "analyzed" || (both && e.previous.status !== "analyzed")
      || (recover && e.recovery.status !== "sampled") || e.recoveryEquations?.status === "unverified"
      || e.cutoffPair?.status === "unverified" || e.recoveryRequestLimits?.status === "unverified"
      || e.batchRecovery?.status === "unverified" || e.currentAnswers?.recovery?.status === "unverified"
      || e.retryHandoffs?.status === "unverified" || e.afterRead?.status === "unverified" || e.receiptPaths?.status === "unverified" || e.reopenedReceipts?.status === "unverified"
      || e.afterLoss?.samples?.status === "unverified") return "unverified";
  if (e.currentChecks && e.currentChecks.status!=="met") return "unverified";
  if ((e.currentContract && !["bounded", "no-claims"].includes(e.currentContract.status)) ||
      (e.previousContract && e.previousContract.status !== "inventory")) return "unverified";
  // A branch can intentionally reject every request. Surface the
  // contradiction for review without treating one refused sample as proof.
  if (!both && checkedRefusals(e.eventRules,e.currentInduction?.digest).some(x=>x.refusal.conflict))
    return "review";
  // Even with a passing example for each combination, a valid input
  // can roll back the entire group, including a due alarm.
  if (!both && checkedJointRefusals(e.eventMultiple,e.currentInduction?.digest).length) return "review";
  if (!both && checkedBlockedReplies(e.blockedReplies,e.currentInduction?.digest).length) return "review";
  if (!both && checkedClosure(e.openingExits,e.currentInduction?.digest)) return "review";
  if (!both) return "analyzed";
  if (e.compatibility.status !== "compatible") return "unverified";
  const [from, to] = e.compatibility.versions;
  if (from === to && e.proof.status === "proved" &&
      !["none", "matched"].includes(e.proof.incomingMigration?.status)) {
    report.blocked = "Fresh decisions match, but the existing migration into v" + to +
      " could have changed. " + (e.proof.incomingMigration?.reason ?? "No incoming migration evidence.");
    return "unverified";
  }
  if (e.upgrade && (e.upgrade.status !== "sampled" || e.proof.migration?.status !== "proved")) {
    report.blocked = e.upgrade.error ?? e.proof.migration?.reason ?? "The migration has only sampled evidence.";
    return "unverified";
  }
  // A proof of the common decisions can settle a syntactic change, e.g.
  // cents / 100 and (cents / 10) / 10. Keep its source differences visible.
  if (earlier.some(r=>r.status==="refused") || replies.some(r=>r.status==="refused")) return "review";
  if (e.guardAdmission?.status === "loss") return "review";
  if (report.changes.some(x => x.basis !== "source" || e.proof.status !== "proved")) return "review";
  if (e.proof.status === "proved" && e.proof.enforcement === "included"
      && e.proof.proven.includes("freshDecisionEquivalence")) return "preserved";
  return "unverified";
}

try {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    decisions: { type: "boolean" }, brief: { type: "boolean" }, json: { type: "boolean" }, out: { type: "string" }, recover: { type: "boolean" },
    peer: { type: "string" },
  } });
  requireThat([1, 2].includes(positionals.length), "Expected gamma review <program.gamma> or gamma review <before.gamma> <after.gamma>");
  report.files = positionals;
  requireThat(!values.decisions || positionals.length===1 && !values.recover && !values.brief,
    "Use --decisions with one file. Omit --brief and --recover.");
  requireThat(values.peer === undefined || values.recover, "Use --recover with --peer to select a local recovery partner.");
  if (values.out !== undefined) { mkdirSync(values.out); out = values.out; }
  else temporary = mkdtempSync(join(tmpdir(), "gamma-review-"));
  report.status = await watchingGuards(()=>review(positionals, values.recover, values.peer));
  if (positionals.length===2 && report.status==="changed") {
    const example=await pairedAnswer(compiler,positionals,report);
    if (example) report.evidence.pairedAnswer=example;
    if (example?.status==="disagreement") {
      report.status="failed";
      report.error=example.error;
    }
  }
  // A fact about displayed answers can never change the release verdict.
  if (["unverified", "incompatible", "review"].includes(report.status)) {
    const displays = displayProof(compiler, positionals, report.evidence);
    if (displays) report.evidence.displayProof = displays;
  }
  const starts = workerCalls(report);
  if (starts) report.evidence.workerCalls = starts;
} catch (error) {
  if (error instanceof CoverageError) report.status="failed";
  report.error = error.message;
}
finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); }
if (out) {
  try { writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" }); }
  catch (error) { report.error = error.message; report.status = "unverified"; out = undefined; }
}
if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else if (args.includes("--decisions")) console.log(decisions(report,out));
else if (args.includes("--brief")) console.log(brief(report,out));
else printReview(report, out);
process.exitCode = exit[report.status] ?? 2;
