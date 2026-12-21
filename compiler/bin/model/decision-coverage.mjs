// The solver only sees the routes it receives. Check the whole list
// against a second traversal of lowered decisions before allowing any
// analysis to use a route, including a branch with an unsatisfiable guard.
import { hash, same } from "./load.mjs";

// The independent walk checks the inventory. A second check can
// also detect edits *after* that walk, including to the field terms.
// It cannot detect a wrong term already produced by the compiler.
const effects=plan=>hash(JSON.stringify([plan.digest,plan.smt,plan.strings,plan.joins,plan.states,plan.handlers,plan.timers,plan.gaps,
  plan.callers,plan.replySchema,plan.viewConstants,plan.observations,plan.resources,...(plan.exchanges ? [plan.exchanges,plan.context] : [])]));

export class CoverageError extends Error {}
function check(condition,message) {
  if (!condition) throw new CoverageError("Decision coverage mismatch · "+message);
}
function guarded(s) {
  check(typeof s==="string" && s.length,"missing request or reply condition");
  return s!=="true";
}

export function checkDecisions(plan,receipts=false) {
  const {coverage,handlers} = plan;
  check(Array.isArray(handlers) && handlers.length && Array.isArray(coverage) &&
    handlers.length===coverage.length,"missing or extra handler");
  const declared = new Map(), armed = new Map(), exits=[];
  check(Array.isArray(plan.timers),"missing timer inventory");
  for (const t of plan.timers) {
    check(!declared.has(t.state),"ambiguous timer in "+t.state);
    declared.set(t.state,[t.event,t.delayMs]);
  }
  let commit=0;
  for (const [index,h] of handlers.entries()) {
    const entry = coverage[index];
    const at = (h.from ? h.from+" on "+h.event : "init")+" L"+h.line;
    check(Array.isArray(entry) && entry.length===6 && same(entry.slice(0,5),
      [h.from,h.event,h.line,h.ambient?.bind,h.ambient?.cancel]),"handler or attempt use at "+at);
    const expected = entry[5];
    check(Array.isArray(expected) && expected.length && Array.isArray(h.routes),"missing exits at "+at);
    let offset=0;
    for (const shape of expected) {
      const first = h.routes[offset];
      const parts = first?.partition===undefined ? 1 : first.partition?.[1];
      check(Number.isSafeInteger(parts) && parts>=1 && offset+parts<=h.routes.length &&
        (parts===1 || receipts),"missing exit or receipt alternatives at "+at);
      for (let i=0;i<parts;i++) {
        const r = h.routes[offset++];
        check(r.commit===commit && (parts===1 ? r.partition===undefined :
          typeof r.variant?.tag==="string" && same(r.partition,[i,parts])),"missing or repeated exit at "+at);
        check(Array.isArray(r.sends) && Array.isArray(r.localReplies),"missing effects at "+at);
        const issued = r.sends.map(s=>[s.operation,s.kind,s.line,guarded(s.when)]);
        const timer = r.entered ? declared.get(r.to) ?? null : null;
        check(same([r.to,r.entered,r.line,issued,r.localReplies.map(guarded),timer],shape),
          "entry, destination or effects at "+at);
        exits.push({from:entry[0],event:entry[1],to:shape[0],entered:shape[1],line:shape[2]});
        if (timer) armed.set(r.to,{state:r.to,event:shape[5][0],delayMs:shape[5][1]});
      }
      commit++;
    }
    check(offset===h.routes.length,"extra exit at "+at);
  }
  // Only credit timers seen on actual entry instructions. Retain a
  // separate copy so later checks can detect a stale declaration.
  plan.entryTimers = [...armed.values()];
  plan.exitInventory = exits;
  delete plan.coverage;
  for (const h of handlers) for (const r of h.routes) {
    delete r.commit;
    delete r.partition;
  }
  plan.checkedEffects=effects(plan);
}

// Add the public expressions only to consumers that read them. The
// decision terms, IDs and all original strings are an unchanged prefix.
export function withViews(plan) {
  if (plan.checkedEffects) checkEffects(plan);
  const extra=plan.observations;
  check(extra && Array.isArray(extra.rows),"missing public answers");
  let i=0;
  const handlers=plan.handlers.map(h=>({...h,routes:h.routes.map(r=>{
    const row=extra.rows[i];
    check(row?.index===i++ && row.to===r.to && row.views && !r.views,"changed public answer inventory");
    return {...r,views:row.views};
  })}));
  check(i===extra.rows.length,"extra public answer");
  const result={...plan,handlers,smt:plan.smt+extra.smt,observations:null};
  for (const k of ["strings","joins","textComparisons","gaps"]) result[k]=[...plan[k],...extra[k]];
  check(new Set(result.strings).size===result.strings.length,"ambiguous public string table");
  if (plan.checkedEffects) result.checkedEffects=effects(result);
  return result;
}

export function checkEffects(plan) {
  checkedExits(plan);
  check(plan.checkedEffects===effects(plan),"changed effects or terms after checking coverage");
}

// Absence of an entry or a path depends on every exit. Keeping just
// handler names would miss a dropped branch in a surviving handler.
export function checkedExits(plan) {
  const exits=plan.handlers.flatMap(({from,event,routes})=>
    routes.map(({to,entered,line})=>({from,event,to,entered,line})));
  check(same(exits,plan.exitInventory),"changed transition inventory");
  return exits;
}
