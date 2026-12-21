// Ask about pairs of dates without guessing their purpose. A reminder
// before a cutoff is often intentional. This relation is about the active
// timer's stored due date, never when the runner delivers a firing.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { replayTimers } from "./timer-replay.mjs";

const bounds = { ...prefixLimits, startMs:"symbolic", maxClockMs:Number.MAX_SAFE_INTEGER,
  fields:32, routes:4096, decisions:512, replays:20, probes:3 };

// Every entry, including same-state re-entry, starts a new generation.
// A stay retaining an active timer must leave its corresponding instant
// unchanged. Ignored or deferred arrivals do not update the state. A
// current timer firing retires that generation. But a replayed *old*
// firing can run beside a newer one, so include those stays as well.
function inventory(plan, machine) {
  const pending = new Set(Object.values(machine.source.states).flatMap(s => s.defer));
  const timers = [], questions = [];
  let sites = 0;
  for (const t of plan.timers) {
    const { state,event,delayMs } = t;
    requireThat(machine.source.states[state].timer === event && Number.isSafeInteger(delayMs) && delayMs >= 0,
      "Inconsistent timer declaration");
    const timer = { ...t,fields:[] };
    timers.push(timer);
    const shape = plan.states.find(s => s.tag === state).shape;
    for (const [key,type] of Object.entries(shape)) {
      if (type !== "Instant") continue;
      requireThat(questions.length < bounds.fields, "Too many timer comparisons");
      const field = { name:key,status:"open" };
      timer.fields.push(field);
      const arms = [], stays = [];
      for (const h of plan.handlers) for (const r of h.routes) {
        if (r.to !== state) continue;
        requireThat(r.entered || h.from === state, "A stay changed the state tag");
        if (!r.entered && h.event === event && !pending.has(event)) continue;
        requireThat(++sites <= bounds.routes, "Too many incoming timer decisions");
        const expected = r.entered ? "(+ " + h.vars.now + " " + delayMs + ")" : h.vars[key];
        const saved = r.updates[key];
        (r.entered ? arms : stays).push({ h,r,expected,saved });
      }
      questions.push({ timer,field,arms,stays });
    }
    if (!timer.fields.length) timer.reason = "No projected saved Instant in this state";
  }
  return { timers,questions };
}

function prove(plan, questions, out) {
  let script = plan.smt;
  const checks = [];
  function check(sites, label) {
    const unknown = sites.filter(s => !s.expected || !s.saved).length;
    const result = { status:sites.length ? "open" : "none", sites:sites.length, unknown };
    if (!sites.length) return result;
    result.check = 2 * checks.length;
    checks.push(result);
    const possible = sites.map(({ h,r }) => and([h.domain,r.when]));
    // Treat every missing term as a possible inequality, even when a
    // different route into the same state is fully represented.
    const different = sites.map(({ expected,saved },i) => and([possible[i],
      expected && saved ? "(distinct " + expected + " " + saved + ")" : "true"]));
    script += "; " + label + "\n";
    for (const test of [or(possible),or(different)])
      script += isolated(test);
    requireThat(script.length <= bounds.bytes,"Timer check too large");
    return result;
  }
  for (const { timer,field,arms,stays } of questions) {
    const label = timer.state + " " + timer.event + " " + field.name;
    field.arm = check(arms,label + " on entry vs now plus delay");
    field.stay = check(stays,label + " before vs after stay");
  }
  if (!checks.length) return;
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length === checks.length * 2 && answers.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete timer checks");
  for (const c of checks) if (answers[c.check] === "sat" && answers[c.check + 1] === "unsat") c.status = "proved";
  const proof = { digest:hash(script),expected:answers };
  if (out) {
    proof.file = "timer-alignment.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  return proof;
}

export async function timerAlignment(compiler,file,digest,out) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,
    scope:"Fresh starts. Compare each projected saved Instant with the active timer due date at entry and after stays.",
    limits:"A difference may be intentional. No claim about guard meaning, eligibility, delivery time, priority or upgrades. Proofs trust the scalar translation, timer semantics and Z3. Examples use SQLite and hypothetical replies.",
    explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,replays:0,confirmed:0 },traces:[] };
  try {
    const plan = inductionPlan(compiler,file,digest);
    if (!plan.timers.length) return;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === plan.digest,"Build changed during timer analysis");
    result.program = p.info;
    const { timers,questions } = inventory(plan,p.machine);
    result.timers = timers;
    if (!questions.length) return { ...result,status:"no-pair" };
    result.proof = prove(plan,questions,out);
    if (p.machine.local) gaps.add("local peer needed");
    else await replayTimers(compiler,file,p,plan,questions,result,gaps);
    for (const { field:f } of questions) {
      if (f.status === "disagreement") continue;
      if (f.earlier || f.later) f.status = "different";
      else if (f.match && f.arm.status === "proved" && ["none","proved"].includes(f.stay.status)) f.status = "equal";
      else if (!f.match) f.reason = "No active timer confirmed in SQLite";
    }
    result.status = result.disagreement || questions.some(q => q.field.status === "disagreement") ? "disagreement" :
      result.traces.length ? "analyzed" : "no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result,gaps:[...gaps] };
}
