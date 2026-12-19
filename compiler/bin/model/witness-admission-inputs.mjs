// An incoming rule may require an exact value which the data samples
// never tried. Try the unreplayed TLC path before other predecessors.
// The solver doesn't own the queue and cannot supply an attempt ID.
import { admittedReplies } from "./admitted-replies.mjs";
import { inductionPlan } from "./induction.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, prefixes } from "./source-prefix.mjs";
import { issuedInputs } from "./witness-issued-inputs.mjs";
import { repeatedStays } from "./witness-repeat.mjs";

export const limits = { ...prefixLimits, steps:6, frontier:128, goals:8, perGoal:6,
  paths:12, assignments:8, attempts:256, bytes:4<<20 };

function goals(plan,trace,other=false) {
  const matches = ({h,r},i) => i>=0 && h.from===(i ? trace[i-1].state : null) &&
    (h.event ?? "init")===trace[i].event && r.to===trace[i].state;
  const last = trace.length-1;
  // Keep all alternatives to the same state, including different hidden
  // choices of the command body in a single handler.
  const predecessors = (tail,prior) => {
    if (!other) return prior.filter(candidate=>matches(candidate,last-tail.length));
    // A launch before the exact remaining suffix would repeat the first
    // search. A different prefix reaching the same suffix is still useful.
    if (tail.length===last && tail.every((step,i)=>matches(step,i+1)))
      return prior.filter(({h})=>h.from!==null);
    return prior;
  };
  return plan.handlers.flatMap(h=>h.routes.map(r=>({h,r,predecessors}))).filter(goal=>matches(goal,last));
}

export function* admittedPaths(compiler,file,p,trace,row,gaps,bounds) {
  const guarded = (p.layout.rules ?? []).filter(r=>r.reply).map(r=>r.operation+"::"+r.reply);
  if (p.machine.local || trace.length>limits.steps || !trace.some(s=>guarded.includes(s.event)) ||
      trace.some((s,i)=>i ? !s.action.startsWith("Step_") : s.action!=="Init")) return;
  try {
    const plan = inductionPlan(compiler,file,p.info.digest);
    const bindings=new Map();
    const admitted = admittedReplies(compiler,file,plan,p,{bindings});
    if (!admitted?.evidence.sites.some(site=>trace.some(s=>s.event===site.event))) return;
    const report = row.admission = {limits,explored:{assignments:0}};
    row.explored.admission=0;
    const {offer,retry}=issuedInputs(admitted.plan,bindings,gaps);
    const exact=prefixes(admitted.plan,goals(admitted.plan,trace),limits,gaps);
    yield* offer(exact,report);
    // Spend only the remaining allowance, and only when the same final
    // reply is guarded. Do not turn a changed path into a TLC replay.
    const paths=limits.paths-report.explored.paths, assignments=limits.assignments-report.explored.assignments;
    if (!paths || !assignments || row.explored.admission>=limits.attempts ||
        !admitted.evidence.sites.some(s=>s.event===trace.at(-1).event && s.from===trace.at(-2)?.state)) return;
    const remaining={...limits,paths,assignments};
    const other=report.other={limits:remaining,explored:{assignments:0}};
    const alternatives=prefixes(admitted.plan,goals(admitted.plan,trace,true),remaining,gaps);
    yield* offer(alternatives,other,true);
    const exhausted=()=>row.explored.sqlite>=bounds.sqlite || row.explored.admission>=limits.attempts;
    if (exhausted()) return;
    const longer=repeatedStays(admitted.plan,p,[...exact,...alternatives],report,gaps,bounds.steps);
    if (longer) yield* offer(longer,report.repeated,true);
    if (!exhausted()) yield* retry(report,bounds.steps);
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
