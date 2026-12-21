// Structural checks and independent source readers shared by both profiles.
import { checkDecisions,withViews } from "./decision-coverage.mjs";
import { checkSourceGuards } from "./guard-source.mjs";
import { checkLocalReplies, checkSourceAssignments } from "./assignment-source.mjs";
import { checkSourceViews } from "./view-source.mjs";
import { hash, requireThat } from "./load.mjs";

// Structural inventory is available even if a solver needed for a
// correspondence check is missing. Only the second stage enables proofs.
export function prepareSource(plan,digest,receipts=false) {
  plan.digest = hash(plan.source);
  checkDecisions(plan,receipts);
  requireThat(digest === undefined || plan.digest === digest, "Program changed during inductive analysis");
  return plan;
}

export function checkSource(plan,{events,views,checkViews,keepGuardSource,keepAssignmentSource,guardOut,viewOut,replyOut=guardOut}) {
  plan.guards = checkSourceGuards(plan,guardOut);
  plan.assignments = checkSourceAssignments(plan,guardOut);
  if (events) plan.localReplyValues = checkLocalReplies(plan,replyOut);
  if ((views || checkViews) && plan.replySchema.views.length) {
    const display = withViews(plan);
    if (views) plan = display;
    plan.viewProjection = checkSourceViews(display,viewOut);
    for (const v of plan.viewReads.views) for (const arm of v.arms) delete arm.source;
  }
  if (!keepAssignmentSource) delete plan.assignmentSource;
  if (!keepGuardSource) {
    delete plan.guardSource;
    delete plan.guardFunctions;
  }
  delete plan.source;
  return plan;
}
