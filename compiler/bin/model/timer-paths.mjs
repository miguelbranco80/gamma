// Once an alarm is active, can work before its firing replace it with
// one due later? Look at all decisions on paths back to its state. The
// path search supplies examples, never assumptions for the bounds.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { replayTimerPaths } from "./timer-paths-run.mjs";

const bounds = { ...prefixLimits, paths:64, perGoal:32, assignments:20, checks:256, decisions:512, stores:12 };

function reachable(origin, edges, backward) {
  const states = new Set([origin]);
  for (const state of states) for (const { h,r } of edges) {
    if ((backward ? r.to : h.from) === state) states.add(backward ? h.from : r.to);
  }
  return states;
}

// Omit only this state's own firing. Another state can reuse the
// same event name. If an old firing can be in the FIFO, retain its
// handler too. Ignoring or queuing an input preserves the scalar.
function returns(plan,machine,timer) {
  const { state,event } = timer;
  const deferred = new Set(Object.values(machine.source.states).flatMap(s => s.defer));
  const edges = plan.handlers.filter(h => h.from !== null &&
    (h.from !== state || h.event !== event || deferred.has(event)))
    .flatMap(h => h.routes.map(r => ({ h,r })));
  const ahead = reachable(state,edges,false), back = reachable(state,edges,true);
  const paths = edges.filter(({ h,r }) => ahead.has(h.from) && back.has(r.to));
  const entries = paths.filter(({ r }) => r.to === state && r.entered);
  // Direct caller reentry alone already has a separate check. Also
  // look for an intervening stay that can move a date used on entry.
  const intervenes = ({ h,r }) => h.from !== state || !plan.callers.includes(h.event) ||
    (!r.entered && Object.keys(r.updates).some(k => h.shape[k] === "Instant" && r.updates[k] !== h.vars[k]));
  if (!entries.length || !paths.some(intervenes)) return;
  const states = [...ahead].filter(s => back.has(s));
  const row = { ...timer, states, status:"open", tests:[],
    routes:paths.map(({ h,r }) => ({ from:h.from, event:h.event, to:r.to, entered:r.entered, line:r.line })) };
  return { paths,entries,row };
}

// Try a scalar shared across the component. A different name in a
// second state is just a guess. Check every copy and update in Z3.
function projection(plan,states,field,type) {
  const names = Object.create(null);
  for (const tag of states) {
    const shape = plan.states.find(s => s.tag === tag).shape;
    if (field.startsWith("start.") || shape[field] === type) names[tag] = field;
    else {
      const keys = Object.keys(shape).filter(k => shape[k] === type);
      if (keys.length !== 1) return;
      names[tag] = keys[0];
    }
  }
  return names;
}

function prove(plan,groups,out) {
  let script = plan.smt;
  let n = 0;
  function check(edges,label,bad,freeClock = false) {
    requireThat(n < bounds.checks,"Too many timer path obligations");
    const test = or(edges.map(({ h,r }) => and([freeClock ? "true" : h.domain,r.when,bad(h,r)])));
    script += "; " + label + "\n" + isolated(test);
    requireThat(script.length <= bounds.bytes,"Timer path query too large");
    return n++;
  }
  for (const { row,paths,entries } of groups) {
    row.entry = check(entries,row.state + " possible return",() => "true");
    const shape = plan.states.find(s => s.tag === row.state).shape;
    for (const [field,type] of Object.entries({ ...shape,...plan.context })) {
      if (type !== "Instant" && (type !== "Nat" || field.startsWith("start."))) continue;
      const names = projection(plan,row.states,field,type);
      if (!names) continue;
      const test = { field,type,names };
      row.tests.push(test);
      const label = row.state + " " + field;
      const old = h => h.vars[names[h.from]];
      // No term means no proof. In particular, do not assume a stay
      // retains a scalar or that a return copies it unchanged.
      const violation = op => (h,r) => {
        const next = field.startsWith("start.") ? old(h) : r.updates[names[r.to]];
        return next && old(h) ? "(" + op + " " + next + " " + old(h) + ")" : "true";
      };
      test.grows = check(paths,label + " can increase",violation(">"));
      if (type === "Nat") test.fails = check(entries,label + " need not decrease",violation(">="));
      else {
        // A handler can additionally require headroom (for instance,
        // now <= deadline - 4ms). Try small source constants as margins.
        // Omit domain bounds so the host clock range cannot imply a guard.
        const margins = [0,1,...plan.constants.filter(n => Number.isSafeInteger(n) && n > 1 && n <= row.delayMs).slice(0,4)];
        test.margins = margins.map(ms => ({ ms,check:check(entries,label + " return with less than " + ms + " ms",h =>
          old(h) ? "(> (+ " + h.vars.now + " " + ms + ") " + old(h) + ")" : "true",true) }));
      }
    }
  }
  const expected = solve(script,bounds).split("\n");
  requireThat(expected.length === n && expected.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete timer path check");
  for (const { row } of groups) {
    if (expected[row.entry] !== "sat") continue;
    for (const t of row.tests) {
      const stable = expected[t.grows] === "unsat";
      if (t.type === "Nat" && stable && expected[t.fails] === "unsat") row.count ??= t.field;
      if (t.type === "Instant") {
        const margins = t.margins.filter(m => expected[m.check] === "unsat");
        if (!margins.length) continue;
        const limit = { field:t.field,marginMs:Math.max(...margins.map(m => m.ms)) };
        if (stable) row.cutoff ??= limit;
        else (row.movable ??= []).push(limit);
      }
    }
    if (row.count || row.cutoff) row.status = "bounded";
  }
  const proof = { digest:hash(script),expected };
  if (out) {
    proof.file = "timer-paths.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  return proof;
}

export async function timerPaths(compiler,file,digest,out) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,
    scope:"From an active timer until the next firing of that timer, including replies, replay, stays and returns through other states. Fresh starts without upgrades or local peers.",
    limits:"A nonincreasing date bounds replacement due dates. A decreasing natural bounds their number. Neither ensures firing, termination or a particular business rule. Trusts checked scalar lowering, timer semantics and Z3. SQLite samples use simulated replies and clocks. Missing samples are inconclusive.",
    explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,stores:0 } };
  try {
    const plan = inductionPlan(compiler,file,digest);
    if (!plan.timers.length) return;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === plan.digest,"Build changed during timer path analysis");
    if (p.machine.local) return { ...result,error:"Local peer needed" };
    result.digest = plan.digest;
    for (const t of plan.timers) requireThat(p.machine.source.states[t.state].timer === t.event &&
      Number.isSafeInteger(t.delayMs) && t.delayMs >= 0,"Inconsistent relative timer");
    const groups = plan.timers.map(t => returns(plan,p.machine,t)).filter(Boolean);
    result.timers = groups.map(g => g.row);
    if (groups.length) {
      result.proof = prove(plan,groups,out);
      await replayTimerPaths(compiler,file,p,plan,groups,result,gaps);
    }
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) { result.error = e.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}

export function printTimerPaths(result,log = console.log) {
  if (!result) return;
  if (result.status !== "analyzed") { log("  Timer path check " + result.status + ".",result.error ?? ""); return; }
  for (const t of result.timers.filter(t => t.sample).slice(0,3)) {
    const { steps,start,replacement,without,atOriginal,cancelled,afterFiring,extension } = t.sample;
    log("  " + t.event + " in " + t.state + " · SQLite moved the due date from " + start.dueAtMs +
      " to " + replacement.dueAtMs + " ms.");
    for (const input of t.sample.history.slice(t.sample.prefixLength)) if (input.claimAtMs !== undefined)
      log("    The worker claimed request #" + input.event.attemptId + " at " + input.claimAtMs + " ms.");
    log("    " + steps.map(s => (s.deferred ? "defer " : s.phase === "Replay" ? "replay " : "") +
      s.event + " at " + s.atMs + " ms").join(" → ") + ".");
    if (extension) log("    " + extension.field + " rose from " + extension.fromMs + " to " + extension.toMs +
      " ms. The reset was too late for the earlier value.");
    for (const c of cancelled.slice(0,3)) log("    SQLite marked " + c.kind + " #" + c.attemptId +
      " Cancelled " + (c.handedOff ? "after handoff." : "before handoff."));
    if (without.state !== atOriginal.state) log("    Pumping at " + start.dueAtMs + " ms reached " +
      without.state + " without this work and " + atOriginal.state + " with it.");
    log("    The replacement fired at " + replacement.dueAtMs + " ms and reached " + afterFiring + ".");
    if (t.cutoff) {
      const met = t.sample.upperMs === replacement.dueAtMs;
      log("    Before the next firing, each replacement is due by the initial " + t.cutoff.field +
        " + " + (t.delayMs - t.cutoff.marginMs) + " ms." + (met ? " This example reached the bound." : ""));
    }
    else if (t.count) log("    Each return consumes at least one from " + t.count + ". No intervening step refills it.");
    else if (t.repeat) {
      const {minMs,maxMs,edges,second}=t.repeat;
      const times=minMs===maxMs?minMs+" ms":minMs+"–"+maxMs+" ms";
      log("    With a second round instead, the alarm moved to "+second.replacement.dueAtMs+" ms.");
      log("    "+edges.map(e=>e.event).join(" then ")+" can keep postponing "+t.event+" ("+times+" per round).");
      log("    Assume immediate dispatch, these exact replies within their time limits, no competing inputs and available clock and ID capacity.");
    }
    else log("    No bound on later replacements was established.");
  }
}
