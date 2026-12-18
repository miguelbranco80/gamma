// Use source conditions to propose concrete input sequences. These
// formulas omit the queue and local worker state. A caller can supply
// necessary startup conditions to refine an otherwise rejected input.
// A model is only a test input. An unsatisfiable query proves nothing
// about paths beyond this search or the reachability of the goal.
import { spawnSync } from "node:child_process";
import { and } from "./induction-logic.mjs";
import { model } from "./solver-values.mjs";
import { hash, requireThat } from "./load.mjs";

export const prefixLimits = {
  steps: 9, frontier: 768, perGoal: 10, goals: 24, paths: 48, assignments: 16,
  elapsedMs: 30 * 86400000, bytes: 8 << 20,
};

function* pathsTo(goal, incoming, bounds, gaps) {
  // Work backwards. Each path ends at the question, so the final
  // decision need not have returned successfully or chosen an exit.
  const pending = [[goal]];
  let found = 0;
  for (const path of pending) {
    const needed = path[0].h.from;
    if (needed === null) {
      // After the first short prefix, optionally try one sequence of
      // stays before the question. Charge it to the same path budget.
      const attempts = [path];
      if (!found && goal.stays?.length && path.length + goal.stays.length <= bounds.steps)
        attempts.push([...path.slice(0,-1), ...goal.stays, goal]);
      for (const attempt of attempts) {
        if (found++ >= bounds.perGoal) { gaps.add("perGoal"); return; }
        yield attempt;
      }
      continue;
    }
    if (path.length >= bounds.steps) { gaps.add("steps"); continue; }
    // An optional search can skip edges based on the suffix already chosen.
    const candidates = incoming.get(needed) ?? [];
    for (const prior of goal.predecessors ? goal.predecessors(path,candidates) : candidates) {
      if (pending.length >= bounds.frontier) { gaps.add("frontier"); break; }
      pending.push([prior, ...path]);
    }
  }
}

export function prefixes(plan, targets, bounds, gaps) {
  const incoming = Map.groupBy(plan.handlers.flatMap(h => h.routes.map(r => ({ h, r }))), s => s.r.to);
  const results = [];
  if (targets.length > bounds.goals) gaps.add("goals");
  const searches = targets.slice(0, bounds.goals).map(t => pathsTo(t, incoming, bounds, gaps));
  // Give each question one short attempt before unrolling more loops.
  while (searches.length) {
    const search = searches.shift(), next = search.next();
    if (next.done) continue;
    if (results.length >= bounds.paths) { gaps.add("paths"); break; }
    results.push(next.value);
    searches.push(search);
  }
  return results;
}

export const rename = (term, i) => term.replace(/\b([xt])(\d+)\b/g, (_, id, n) => id + i + "_" + n);
const equal = (x,y) => "(= " + x + " " + y + ")";
const scalar = type => type === "Bool" ? "boolean" : type === "String" ? "string" : "number";

export function query(path, plan, bounds) {
  const clauses = [], variables = [], immediate = [];
  // The default keeps the original zero-based schedules. A symbolic start
  // separates an absolute clock (maxClockMs) from time spent in this search
  // (elapsedMs), including a one-step test close to the safe integer limit.
  const { startMs = 0, maxClockMs = Number.MAX_SAFE_INTEGER } = bounds;
  const symbolic = startMs === "symbolic";
  requireThat(Number.isSafeInteger(bounds.elapsedMs) && bounds.elapsedMs >= 0 &&
    Number.isSafeInteger(maxClockMs) && maxClockMs >= 0 &&
    (symbolic || (Number.isSafeInteger(startMs) && startMs >= 0 && startMs <= maxClockMs)),
    "Invalid prefix clock bounds");
  const first = rename(path[0].h.vars.now, 0);
  let entered = 0;
  for (const [i, { h, r, goal }] of path.entries()) {
    const local = s => rename(s, i);
    clauses.push(local(h.domain), local(h.valid), local(r ? r.when : goal));
    const now = local(h.vars.now);
    if (i === 0) clauses.push(symbolic ? "(<= 0 " + now + " " + maxClockMs + ")" : equal(now, startMs));
    else {
      const prior = path[i - 1];
      const previous = rename(prior.h.vars.now, i - 1);
      const end = startMs === 0 ? bounds.elapsedMs : "(+ " + first + " " + bounds.elapsedMs + ")";
      clauses.push("(<= " + previous + " " + now + " " + end + ")");
      if (maxClockMs < Number.MAX_SAFE_INTEGER) clauses.push("(<= " + now + " " + maxClockMs + ")");
      if (prior.r.entered) entered = i - 1;
      const timer = plan.timers.find(t => t.state === h.from && t.event === h.event);
      if (timer) {
        const at = rename(path[entered].h.vars.now, entered);
        const due = "(+ " + at + " " + timer.delayMs + ")";
        // A worker may be late. Keep the actual due date in the event.
        // Prefer an on-time sample when that can still reach the target.
        if (bounds.lateTimers) {
          clauses.push("(<= " + due + " " + now + ")");
          immediate.push(equal(now,due));
        } else clauses.push(equal(now,due));
      } else immediate.push(equal(now,previous));
    }
    for (const [k, x] of Object.entries(h.vars)) {
      if (i && k.startsWith("start.")) {
        clauses.push(equal(local(x), rename(path[0].h.vars[k], 0)));
      } else if (k === "saved" || k.startsWith("saved.")) {
        const written = path[i - 1].r.updates[k];
        if (written !== undefined) clauses.push(equal(local(x), rename(written, i - 1)));
      } else {
        variables.push({ id: local(x), field: i + ":" + k, type: scalar(h.shape[k] ?? h.slots?.[k]) });
      }
    }
  }
  // Prefer a small witness when a routine error and a safe-integer
  // overflow both satisfy the target. Full-domain checks remain first.
  const size = bounds.exampleMagnitude ?? 1000000;
  requireThat(Number.isSafeInteger(size) && size>=0, "Invalid example magnitude");
  const small = variables.filter(v => v.type === "number" && !v.field.endsWith(":now"))
    .map(({ id }) => "(<= (- " + size + ") " + id + " " + size + ")");
  return { path, variables, strings: plan.strings, test: and(clauses), immediate: and(immediate), small: and(small) };
}

export function solve(script, bounds, timeout = 7000) {
  requireThat(script.length <= bounds.bytes, "Source path query too large");
  const r = spawnSync("z3", ["-in", "-smt2", "-T:5"], { input: script, encoding: "utf8",
    timeout, maxBuffer: bounds.bytes });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), "Source path solver did not finish");
  return r.stdout.trim().replaceAll("\r","");
}

export function* proposals(plan, targets, report, gaps, bounds = prefixLimits, restrict) {
  yield* pathProposals(plan, prefixes(plan,targets,bounds,gaps), report, gaps, bounds, restrict);
}

// Shared by callers which already selected concrete source paths.
export function* pathProposals(plan, paths, report, gaps, bounds, restrict) {
  const { explored } = report;
  explored.paths = paths.length;
  if (!paths.length) { gaps.add("no prefix"); return; }
  const max = Math.max(...paths.map(p => p.length));
  const start = plan.startConditions ?? "";
  requireThat(max * plan.smt.length+start.length <= bounds.bytes, "Source path header too large");
  const head = Array.from({ length: max }, (_,i) => rename(i===0 ? plan.smt+start : plan.smt, i));
  const queries = paths.map(p => query(p, plan, bounds));
  // A second, earlier decision may supply a request field needed to
  // exercise this target. This only narrows candidate test inputs.
  if (restrict) for (const q of queries) q.test = and([q.test,restrict(q.path)]);
  // Prefer familiar clock starts if equally useful. In particular, a
  // user-supplied duration may already overflow one millisecond into
  // the epoch. A very large start would obscure which input matters.
  if (bounds.startMs === "symbolic" && bounds.preferSmallStart) {
    const start = q => rename(q.path[0].h.vars.now, 0);
    const checks = queries.map(q => [0, 1].map(t => "(push 1)\n(assert " + and([q.test, equal(start(q),t)]) +
      ")\n(check-sat)\n(pop 1)\n").join("")).join("");
    const answers = solve(head.join("") + checks, bounds).split("\n");
    requireThat(answers.length === 2 * queries.length && answers.every(s => ["sat","unsat","unknown"].includes(s)),
      "Incomplete clock preference search");
    for (const [i, q] of queries.entries()) {
      const choice = [0, 1].find(t => answers[2 * i + t] === "sat");
      if (choice !== undefined) q.test = and([q.test, equal(start(q),choice)]);
    }
  }
  // Prefer the same clock on adjacent non-timer steps when possible.
  const body = queries.map(q => "(push 1)\n(assert " + q.test + ")\n(check-sat)\n" +
    "(push 1)\n(assert " + q.immediate + ")\n(check-sat)\n" +
    "(assert " + q.small + ")\n(check-sat)\n(pop 1)\n" +
    "(assert " + q.small + ")\n(check-sat)\n(pop 1)\n").join("");
  const checks = solve(head.join("") + body, bounds).split("\n");
  requireThat(checks.length === paths.length * 4 && checks.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete prefix search");
  if (checks.includes("unknown")) gaps.add("unknown");
  explored.satisfiable = paths.filter((_,i) => checks[4*i] === "sat").length;
  for (const [i,q] of queries.entries()) {
    if (checks[4*i] !== "sat") continue;
    if (explored.assignments >= bounds.assignments) { gaps.add("assignments"); return; }
    const immediate = checks[4*i + 1] === "sat";
    const small = checks[4*i + (immediate ? 2 : 3)] === "sat";
    const test = and([q.test, immediate ? q.immediate : "true", small ? q.small : "true"]);
    // A preferred example is optional on this exact path. Keep the
    // normal model when the stronger condition cannot be satisfied.
    const prefix = head.slice(0, q.path.length).join("") + "(assert " + test + ")\n";
    const modelQuery = "(check-sat)\n(get-value (" + q.variables.map(v => v.id).join(" ") + "))\n";
    const prefer = q.path.at(-1).prefer;
    let script = prefix + modelQuery, answer;
    if (prefer) {
      const extra = "(assert " + rename(prefer,q.path.length-1) + ")\n";
      try {
        if (script.length+extra.length<=bounds.bytes &&
            solve(prefix + extra + "(check-sat)\n",bounds) === "sat") {
          const candidate = solve(prefix + extra + modelQuery,bounds);
          if (candidate.startsWith("sat\n")) {
            script=prefix + extra + modelQuery;
            answer=candidate;
          }
        }
      } catch {
        gaps.add("Optional example search unavailable");
      }
    }
    answer ??= solve(script, bounds);
    requireThat(answer.startsWith("sat\n"), "Could not reproduce selected prefix");
    const values = model(q, answer.slice(4));
    const steps = q.path.map(({ h, r }, j) => {
      const fields = Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith(j + ":"))
        .map(([k,v]) => [k.slice(k.indexOf(":") + 1),v]));
      return { from: h.from, event: h.event, to: r?.to, fields, ...bounds.lateTimers && {lateTimers:true} };
    });
    explored.assignments++;
    yield { steps, target: q.path.at(-1).target, digest: hash(script) };
  }
}
