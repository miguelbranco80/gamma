// A fair abstract cycle can suggest repeated resets. Separately bound the
// actual dates, or check a closed decision that replaces one generation
// with another while time advances. Never infer that an alarm must fire.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { replayRenewals } from "./timer-renewal-run.mjs";

const bounds = { ...prefixLimits, paths:24, assignments:8, decisions:256, stores:12, checks:256 };

// For a contiguous stay in one tag, check every direct caller route,
// including a stay that might extend a cutoff for a *different* caller.
// A missing term is a possible violation, never an implicit frame rule.
function inventory(plan, result, out) {
  let script = plan.smt;
  const goals = [], tests = [];
  function check(sites, label, bad, unrestricted = false) {
    requireThat(tests.length < bounds.checks, "Too many timer renewal obligations");
    // Avoid mistaking a bounded machine clock for an application
    // cutoff. For timing implications, even an arbitrary integer now
    // must satisfy the relation if the branch conditions hold.
    const test = or(sites.map(({h,r}) => and([unrestricted ? "true" : h.domain, r.when, bad(h,r)])));
    script += "; " + label + "\n" + isolated(test);
    requireThat(script.length <= bounds.bytes, "Timer renewal query too large");
    return tests.push(label)-1;
  }
  for (const timer of plan.timers) {
    const { state, delayMs } = timer;
    requireThat(Number.isSafeInteger(delayMs) && delayMs >= 0, "Invalid relative timer");
    const handlers = plan.handlers.filter(h => h.from === state && plan.callers.includes(h.event)
      && !plan.timers.some(t => t.event === h.event));
    const loops = handlers.flatMap(h => h.routes.filter(r => r.to === state).map(r => ({h,r})));
    const entries = loops.filter(e => e.r.entered);
    const row = { ...timer, status:"fixed", callers:[...new Set(entries.map(e => e.h.event))], tests:[] };
    // A fixed alarm can also mean an ignored event or an unreachable
    // re-entry. Name a handler only when all its routes really stay.
    const stays = handlers.filter(h=>h.routes.length && h.routes.every(r=>r.to===state && r.entered===false));
    if (stays.length) row.keptBy = stays.map(h=>({event:h.event,line:h.line,routes:h.routes.length}));
    result.timers.push(row);
    if (!entries.length) continue;
    row.status = "open";
    for (const { h, r } of entries) goals.push({ h, goal:r.when, target:row });
    row.entry = check(entries, state + " caller reentry", () => "true");
    const shape = plan.states.find(s => s.tag === state).shape;
    for (const [field, type] of Object.entries({ ...shape, ...plan.context })) {
      if (type !== "Instant" && (type !== "Nat" || field.startsWith("start."))) continue;
      const label = state + " " + field;
      const old = h => h.vars[field];
      const next = (h,r) => field.startsWith("start.") ? old(h) : r.updates[field];
      const grows = check(loops, label + " can increase", (h,r) =>
        next(h,r) && old(h) ? "(> " + next(h,r) + " " + old(h) + ")" : "true");
      if (type === "Nat") {
        const fails = check(entries, label + " may not decrease on reentry", (h,r) =>
          next(h,r) && old(h) ? "(>= " + next(h,r) + " " + old(h) + ")" : "true");
        row.tests.push({ field, type, grows, fails });
      } else {
        const time = op => check(entries, label + " reentry when now " + op + " date", h =>
          old(h) ? "(" + op + " " + h.vars.now + " " + old(h) + ")" : "true",true);
        row.tests.push({ field, type, grows, atOrAfter:time(">="), after:time(">") });
      }
    }
  }
  if (!tests.length) return [];
  const expected = solve(script,bounds).split("\n");
  requireThat(expected.length === tests.length && expected.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete timer renewal obligations");
  result.proof = { digest:hash(script), expected };
  if (out) {
    result.proof.file = "timer-renewal.smt2";
    writeFileSync(join(out,result.proof.file),script,{flag:"wx"});
  }
  for (const row of result.timers) {
    if (row.status === "fixed") continue;
    if (expected[row.entry] === "unsat") { row.status = "fixed"; continue; }
    if (expected[row.entry] !== "sat") continue;
    for (const t of row.tests) {
      if (expected[t.grows] !== "unsat") continue;
      if (t.type === "Nat") {
        if (expected[t.fails] === "unsat") row.count ??= t.field;
      } else if (expected[t.after] === "unsat") {
        // Integer milliseconds. A strict guard leaves one fewer millisecond.
        row.cutoff ??= { field:t.field, strict:expected[t.atOrAfter] === "unsat" };
      }
    }
    if (row.count || row.cutoff) row.status = "bounded";
  }
  return goals.filter(g => g.target.status !== "fixed");
}

export async function timerRenewal(compiler,file,digest,out) {
  const result = { status:"unverified", timers:[], bounds,
    scope:"Direct caller steps staying in one state tag with an active relative timer. No interleaved replies, FIFO replay, firing, upgrades or local peers. A stay preserves the timer. An entry replaces it. A sample uses two fresh SQLite stores, simulated replies and a pump on the original due date.",
    limits:"Fixed excludes caller reentry. A nonincreasing cutoff bounds every replacement due date by its initial value plus delay, less 1 ms if strict. A decreasing natural bounds replacements by its initial count. Neither bound ensures firing or an exit. Trusts checked lowering, scalar terms, Z3 and the runtime timer rule.",
    explored:{ paths:0, satisfiable:0, assignments:0, decisions:0, stores:0 } };
  const gaps = new Set();
  try {
    const plan = inductionPlan(compiler,file,digest);
    if (!plan.timers.length) return;
    result.digest = plan.digest;
    const goals = inventory(plan,result,out);
    if (goals.length) await replayRenewals(compiler,file,plan,goals,result,gaps);
    for (const row of result.timers) if (row.status === "open") {
      row.reason = row.sample ? "No bound found and no closed, clock-independent repeat was certified."
        : "No bound found or later timer generation confirmed in this search.";
    }
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) { result.error = e.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}

export function printRenewals(result, log = console.log) {
  if (!result) return;
  if (result.status !== "analyzed") { log("  Timer renewal check " + result.status + ".",result.error ?? ""); return; }
  for (const t of result.timers.filter(t=>t.keptBy?.length).slice(0,3))
    log("  "+t.state+" · handling "+t.keptBy.map(x=>x.event).join(" or ")+
      " leaves the due time of an active "+t.event+" unchanged.");
  const rows = result.timers.filter(t => t.status !== "fixed");
  for (const t of rows.slice(0,3)) {
    const s = t.sample;
    log("  " + t.event + " in " + t.state + " · direct callers remaining in this state");
    if (s) log("    SQLite · " + s.event.kind + " moved the due date from " + s.start.dueAtMs +
      " to " + s.moves.map(m => m.dueAtMs).join(" then ") + " ms.");
    if (s && s.noCaller.state !== s.atOriginal.state) log("    At " + s.start.dueAtMs +
      " ms the worker reached " + s.noCaller.state + " without " + s.event.kind +
      " and " + s.atOriginal.state + " with it.");
    if (t.cutoff) log("    Each replacement is due by the initial " + t.cutoff.field + " + " +
      (t.delayMs - Number(t.cutoff.strict)) + " ms.");
    else if (t.count) log("    Each reset consumes at least one from " + t.count + ". No caller replenishes it here.");
    else if (t.status === "renewable") log("    The same input every " + t.repeat.periodMs +
      " ms can keep moving it while clock, IDs and storage permit.");
    else log("    Further repetition is open.");
  }
  if (rows.length > 3) log("    " + (rows.length-3) + " more in --json");
}
