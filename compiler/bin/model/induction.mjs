import { CoverageError } from "./decision-coverage.mjs";
import { requireThat } from "./load.mjs";
import { inductRelations } from "../core/proof.mjs";
import { sourceModel } from "../core/source.mjs";
export { certifiedInputs } from "../core/source.mjs";
export { inductRelations, relationCertificate } from "../core/proof.mjs";
import { outgoing } from "./outgoing-facts.mjs";
import { requestLimits } from "./request-limits.mjs";
import { replyTotals } from "./reply-totals.mjs";
import { replyBalances } from "./reply-balances.mjs";
import { evaluations } from "./evaluations.mjs";
import { ranking } from "./ranking.mjs";
import { prepareSource, checkSource } from "./checked-plan.mjs";
import { count, handled, invoke, solver, proposeRelations,
  relationCandidates as candidates, countThresholds as thresholds } from "./relations.mjs";

export { prepareSource, checkSource, proposeRelations, candidates as relationCandidates, thresholds as countThresholds };

export function inductionPlan(compiler, file, digest, options = {}) {
  const {exchange,views,receipts,events}=options;
  requireThat([exchange,views,receipts,events].filter(Boolean).length<=1,"Choose one source projection");
  const cmd = receipts ? "__receipt-plan" : views ? "__observation-plan" :
    exchange ? "__exchange-plan" : "__induction-plan";
  const input = JSON.parse(invoke(compiler,[cmd,file]));
  const plan = exchange ? { ...input.plan, exchangeTerms: input.terms } : input;
  return checkedInductionPlan(plan,digest,options);
}

// A public verification can pass the checked snapshot directly. Rebuilding
// the root file after TLC could otherwise mix two different programs.
export function checkedInductionPlan(plan,digest,{ receipts=false,events=false,views=false,
    keepGuardSource=false,keepAssignmentSource=false,guardOut,viewOut=guardOut,replyOut=guardOut }={}) {
  prepareSource(plan,digest,receipts);
  return checkSource(plan,{receipts,events,views,keepGuardSource,keepAssignmentSource,guardOut,viewOut,replyOut});
}

// Report composition only. Source and runtime evidence share the graph,
// candidate elimination, final induction rule and certificate checker.
export function induct(plan, out, { statesOnly = false, evaluationsOnly = false, conditions } = {}) {
  const { model,stats,proof } = sourceModel(plan,out,{statesOnly,evaluationsOnly,conditions});
  const { states,operations } = model;
  const gaps = [...plan.gaps];
  if (model.skippedTags) gaps.push("Skipped " + model.skippedTags + " constructor tests at the state fact limit");
  if (stats.unresolved) gaps.push("Some state conjectures were unresolved and discarded.");
  const { skipped, unknown, truncated } = model.hints.stats;
  if (skipped || unknown || truncated) gaps.push("Some numeric threshold suggestions were omitted. Bounds may be loose.");
  if (stats.prerequisites?.skipped) gaps.push("Skipped " + stats.prerequisites.skipped + " groups of prerequisites at the search limit");
  if (stats.prerequisites?.skippedTriples) gaps.push("Skipped " + stats.prerequisites.skippedTriples + " three-flag assignments at the search limit");
  if (stats.prerequisites?.skippedImplications) gaps.push("Skipped " + stats.prerequisites.skippedImplications + " Boolean implications at the search limit");
  const all = [...states.values()];
  if (statesOnly) return { digest: plan.digest, proof, states: all, gaps };
  const checks = { checks: 0 };
  const solve = script => invoke("z3", ["-in","-smt2","-T:8"], script);
  const evaluation = evaluations(plan, model, solver(checks), solve, out, proof.digest);
  stats.evaluationChecks = checks.checks;
  if (evaluationsOnly) return { status: "proved", digest: plan.digest, proof, evaluation, gaps, states:all,
    guards:plan.guards, assignments:plan.assignments };
  const requests = operations.map(({ operation, kind }) => {
    const maxima = all.filter(s => !s.excluded).map(s => s.facts.find(f => f.a === count(operation) && f.op === "<=" && Number.isSafeInteger(f.b))?.b);
    const counters = all.flatMap(s => s.facts.filter(f => f.a === count(operation) && f.op === "==")
      .map(f => ({ state: s.tag, field: f.b, shift: f.shift })));
    return { operation, kind, upperBound: maxima.length && maxima.every(Number.isSafeInteger) ? Math.max(...maxima) : null, counters };
  });
  // The inference covers even spurious answers. A bound using one
  // handled answer per request has a different premise. Keep it separate.
  for (const { operation, trigger } of operations) {
    if (!trigger || !all.every(s => s.excluded || s.facts.some(f =>
      f.a === count(operation) && f.op === "<=" && f.b === handled(trigger)))) continue;
    const n = requests.find(r => r.operation === trigger).upperBound;
    const item = requests.find(r => r.operation === operation);
    if (n !== null && (item.upperBound === null || n < item.upperBound)) item.withSingleReply = { trigger, upperBound: n };
  }
  const snapshotEvaluation = plan.snapshots ?
    evaluations(plan.snapshots, null, solver({ checks:0 }), solve, out) : undefined;
  const progress = { checks: 0 };
  const ranked = ranking(plan, model, solver(progress), solve, out, proof.digest);
  ranked.checks = progress.checks;
  return { status: "proved", digest: plan.digest, proof, stats, requests, states: all, prerequisites: model.rules, evaluation, snapshotEvaluation, ranking: ranked, gaps,
    outgoing: outgoing(model, solver({ checks: 0 }), solve, out, proof.digest, plan.constants),
    requestLimits: requestLimits(plan,solver({ checks:0 }),solve,out,inductRelations),
    replyTotals: replyTotals(plan,model,solver({checks:0}),solve,out,proof),
    replyBalances: replyBalances(plan,model,solver({checks:0}),solve,out,proof),
    scope: "All successful decisions from fresh starts on validated values and safe clocks, including replay. Counts refer to new requests queued by the program.",
    limits: [
      "The compiler, scalar translation and Z3 are trusted. No migration, host delivery or recipient commit is proved.",
      "The initial domain can include invalid values and failed decisions. Existence of an actual start or path is not proved.",
      ...model.admissions.length ? ["Numeric conditions on caller data rely on the generated event validator at delivery and deferred replay."] : [],
      "Prerequisites are necessary only in the indicated handler. They can be incomplete and never establish sufficiency.",
      "Numeric bounds are necessary. They can be loose. Reaching an endpoint requires separate evidence.",
      "A missing bound is inconclusive. A finite upper bound need not be tight. The withSingleReply bound assumes at most one handled reply per queued request on its trigger. Repetition results list their own assumptions.",
    ] };
}

// Optional for interactive inspection. Absence of a solver cannot
// confer a proof. CI requires and tests these certificates separately.
export function sourceFacts(compiler, file, out) {
  let plan;
  try {
    plan = inductionPlan(compiler, file, undefined, {events:true,guardOut:out});
    const result={...induct(plan, out),guards:plan.guards,assignments:plan.assignments};
    if (plan.handlers.some(h=>h.routes.some(r=>r.localReplies.length)))
      result.localReplyValues=plan.localReplyValues;
    if (plan.replySchema.views.length) {
      try {
        const alternate={};
        const reads=inductionPlan(compiler,file,plan.digest,{
          views:true,viewOut:out ?? false,guardOut:{dir:out,base:plan,alternate}
        });
        result.viewProjection=reads.viewProjection;
        if (Object.keys(alternate).length) result.viewProjection.alternate=alternate;
      } catch (error) {
        if (error instanceof CoverageError) throw error;
        result.viewProjection={status:"unverified",error:error.message.slice(0,300)};
      }
    }
    return result;
  } catch (error) {
    if (error instanceof CoverageError) throw error;
    // Keep the build identity for independent analyses. Only a certified
    // result supplies invariants, request bounds or other induction facts.
    return { status: "unverified", digest: plan?.digest, error: error.message.slice(0, 300) };
  }
}

// Replay old targets, never old assumptions. Keep both certificates
// distinct from what the current source alone suggested checking.
export function recheckRequestLimits(compiler, file, digest, changes, out) {
  const retry = changes.filter(c => c.kind === "request-limit");
  if (!retry.length) return;
  try {
    const plan = inductionPlan(compiler,file,digest);
    const solve = script => invoke("z3",["-in","-smt2","-T:8"],script);
    return { digest, requested:retry.length,
      ...requestLimits(plan,solver({ checks:0 }),solve,out,inductRelations,retry) };
  } catch (error) {
    return { status:"unverified", rows:[], error:error.message.slice(0,300) };
  }
}
