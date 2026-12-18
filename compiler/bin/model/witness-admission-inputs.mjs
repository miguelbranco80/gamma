// An incoming rule may require an exact value which the data samples
// never tried. Ask for joint inputs only on an unreplayed TLC path.
// The solver doesn't own the queue and cannot supply an attempt ID.
import { admittedReplies } from "./admitted-replies.mjs";
import { inductionPlan } from "./induction.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";

export const limits = { ...prefixLimits, steps:6, frontier:128, goals:8, perGoal:6,
  paths:12, assignments:8, attempts:256, bytes:4<<20 };

function goals(plan,trace) {
  const matches = ({h,r},i) => i>=0 && h.from===(i ? trace[i-1].state : null) &&
    (h.event ?? "init")===trace[i].event && r.to===trace[i].state;
  const last = trace.length-1;
  // Keep all alternatives to the same state, including different hidden
  // choices of the command body in a single handler.
  const predecessors = (tail,prior) => prior.filter(candidate=>matches(candidate,last-tail.length));
  return plan.handlers.flatMap(h=>h.routes.map(r=>({h,r,predecessors}))).filter(goal=>matches(goal,last));
}

export function* admittedPaths(compiler,file,p,trace,row,gaps) {
  const guarded = (p.layout.rules ?? []).filter(r=>r.reply).map(r=>r.operation+"::"+r.reply);
  if (p.machine.local || trace.length>limits.steps || !trace.some(s=>guarded.includes(s.event)) ||
      trace.some((s,i)=>i ? !s.action.startsWith("Step_") : s.action!=="Init")) return;
  try {
    const plan = inductionPlan(compiler,file,p.info.digest);
    const admitted = admittedReplies(compiler,file,plan,p);
    if (!admitted?.evidence.sites.some(site=>trace.some(s=>s.event===site.event))) return;
    const report = row.admission = {limits,explored:{assignments:0}};
    row.explored.admission=0;
    yield* proposals(admitted.plan,goals(admitted.plan,trace),report,gaps,limits);
  } catch (e) {
    gaps.add("Reply input search unavailable. "+e.message.slice(0,140));
  }
}

export function seeds(p,proposal,prior,gaps) {
  const step = proposal.steps[prior.trace.length];
  if (!step || step.from!==(prior.frame?.state.tag ?? null)) return [];
  return inputsFor(p,step,prior.frame,gaps)
    .filter(input=>input.atMs<=limits.elapsedMs && valid(p,input));
}
