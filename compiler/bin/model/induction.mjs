// The bounded model asks the same induction rule for calculation
// obligations or state exclusions. It cannot fall back to shape inference.
import { sourceModel } from "../core/source.mjs";
import { requireThat } from "./load.mjs";
import { evaluationReport } from "./evaluation-certificate.mjs";
import { prepareSource, checkSource } from "./checked-plan.mjs";
import { invoke } from "./relations.mjs";

export { prepareSource,checkSource };
export { certifiedInputs } from "../core/source.mjs";
export { inductRelations,relationCertificate } from "../core/proof.mjs";
export { proposeRelations,relationCandidates,countThresholds } from "./relations.mjs";

export function inductionPlan(compiler, file, digest, options = {}) {
  const plan = JSON.parse(invoke(compiler,["__induction-plan",file]));
  return checkedInductionPlan(plan,digest,options);
}

// A public verification can pass the checked snapshot directly. Rebuilding
// the root file after TLC could otherwise mix two different programs.
export function checkedInductionPlan(plan,digest,options={}) {
  prepareSource(plan,digest);
  return checkSource(plan,options);
}

// Report composition only. Source and runtime evidence share the graph,
// candidate elimination, final induction rule and certificate checker.
export function induct(plan, out, { statesOnly = false, evaluationsOnly = false, conditions } = {}) {
  requireThat(statesOnly !== evaluationsOnly,"Choose a state exclusion or calculation check");
  const { model,stats,proof } = sourceModel(plan,out,{statesOnly,evaluationsOnly,conditions});
  const { states } = model;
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
  const evaluation = evaluationReport(plan,model,out,proof.digest);
  stats.evaluationChecks = evaluation.checks;
  return { status: "proved", digest: plan.digest, proof, evaluation, gaps, states:all,
    guards:plan.guards, assignments:plan.assignments };
}
