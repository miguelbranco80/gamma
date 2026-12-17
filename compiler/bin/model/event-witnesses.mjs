// Supplement the ordinary shortest paths only for missing examples. A
// stay that overwrites the same fields twice can otherwise spend the
// budget before two independent updates have even been tried together.
import {and,or} from "./induction-logic.mjs";
import {dependencies} from "./numeric-thresholds.mjs";
import {proposals} from "./source-prefix.mjs";

// When two options are compared, first try different payloads. An exit
// may require exact equality, so retain the unrestricted goal as well.
function different(h,keys) {
  const tags=keys.filter(k=>k.endsWith(".#isSome"));
  if (tags.length!==2) return;
  const [left,right]=tags.map(k=>k.replace(/\.#isSome$/,".#Some"));
  const terms=[];
  for (const k of keys) if (k===left || k.startsWith(left+".")) {
    const other=right+k.slice(left.length);
    if (h.vars[other] && h.slots[k]===h.slots[other])
      terms.push("(distinct "+h.vars[k]+" "+h.vars[other]+")");
  }
  if (terms.length) return and([...tags.map(k=>h.vars[k]),or(terms)]);
}

// A first-pass path can now supply both saved records too. Prefer a
// visible difference there without requiring one for satisfiability.
export function savedPreference(plan,h) {
  if (Object.keys(h.vars).filter(k=>k.startsWith("saved.") && k.endsWith(".#isSome")).length<2) return;
  const used=dependencies(plan.smt);
  return goal=>different(h,used(h,[goal]).map(([k])=>k).filter(k=>k.startsWith("saved.")));
}

export function* savedExamples(plan,missing,bounds,explored,gaps,restrict) {
  const used=dependencies(plan.smt);
  const saved=(h,terms)=>used(h,terms).map(([k])=>k).filter(k=>k==="saved" || k.startsWith("saved."));
  // A preference must never take a missing target's usual share.
  let hints=Math.min(bounds.goals,Math.floor(bounds.paths/bounds.perGoal))-missing.length;
  const jobs=[];
  for (const job of missing) {
    const keys=saved(job.h,[job.goal]);
    // Even an unconditional reply can need several updates to enable
    // the earlier decision which sent its request.
    if (!keys.length && !job.h.event?.includes("::")) continue;
    // Follow saved data backwards through copies, calculations and
    // guards. A stay may also issue a request used later without
    // changing any saved value. Only replay checks actual pending work.
    function predecessors(path,candidates) {
      const usedLater=s=>path.some(({h})=>h.event?.startsWith(s.operation+"::"));
      let needed=keys;
      for (let i=path.length-2;i>=0;i--) {
        const {h,r}=path[i];
        const guards=r.sends.filter(usedLater).map(s=>s.when);
        needed=saved(h,[r.when,...guards,...needed.map(k=>r.updates[k]).filter(Boolean)]);
      }
      return candidates.filter(({h,r})=>r.entered || r.sends.some(usedLater) ||
        needed.some(k=>r.updates[k] && r.updates[k]!==h.vars[k]));
    }
    const hint=different(job.h,keys);
    if (hint && hints>0) {
      jobs.push({...job,goal:and([job.goal,hint]),predecessors});
      hints--;
    }
    jobs.push({...job,predecessors});
  }
  if (!jobs.length) return;
  const trial={explored:{assignments:0}};
  // One more batch split between just the missing targets. Both passes
  // share the original limits on decisions and committed SQLite stores.
  const perGoal=Math.max(bounds.perGoal,Math.floor(bounds.paths/jobs.length));
  // An inconclusive search leaves the original partial rule intact.
  // Validation, admission and replay happen outside this generator.
  try { yield* proposals(plan,jobs,trial,gaps,{...bounds,perGoal},restrict); }
  catch (e) { gaps.add(e.message.slice(0,100)); }
  finally {
    const stats=explored.saved??={paths:0,assignments:0};
    stats.paths+=trial.explored.paths??0;
    stats.assignments+=trial.explored.assignments;
  }
}
