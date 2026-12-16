// Derive scalar invariants from checked decisions. A request counter is
// mathematical bookkeeping, absent from both the runtime and the program.
// Every successful step increases it by the number of new queues, even if
// an entry simultaneously retires an old attempt of the same operation.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, requireThat } from "./load.mjs";
import { and, or, numeric, holds, compact, invariant } from "./induction-logic.mjs";
import { outgoing } from "./outgoing-facts.mjs";
import { evaluations } from "./evaluations.mjs";
import { ranking } from "./ranking.mjs";
import { prerequisites, obligations } from "./prerequisites.mjs";

const caps = { paths: 1024, states: 96, methods: 12, facts: 8000, rounds: 128, checks: 40000, bytes: 16 << 20 };
const count = name => "queued(" + name + ")";
const handled = name => "handled(" + name + ")";
const answer = event => event?.includes("::") ? event.split("::")[0] : null;
const saved = name => name === "saved" || name.startsWith("saved.");

function invoke(command, args, input) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 12000, maxBuffer: caps.bytes, input });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), r.stderr.trim() || command + " did not complete");
  return r.stdout.trim();
}

export function inductionPlan(compiler, file, digest) {
  const plan = JSON.parse(invoke(compiler, ["__induction-plan", file]));
  plan.digest = hash(plan.source);
  requireThat(digest === undefined || plan.digest === digest, "Program changed during inductive analysis");
  delete plan.source;
  return plan;
}

function solver(counters) {
  return function check(prefix, questions) {
    requireThat((counters.checks += questions.length) <= caps.checks, "Too many inductive checks");
    const body = prefix + questions.map(x => "(push 1)\n(assert " + x + ")\n(check-sat)\n(pop 1)\n").join("");
    requireThat(body.length < caps.bytes, "Inductive query too large");
    const answers = invoke("z3", ["-in", "-smt2", "-T:8"], body).split(/\r?\n/);
    requireThat(answers.length === questions.length && answers.every(x => x === "sat" || x === "unsat"),
      "Inductive solver returned an incomplete answer");
    return answers.map(x => x === "sat");
  };
}

function thresholds(plan) {
  const ns = plan.constants.filter(n => Number.isSafeInteger(n) && n >= 0 && n <= 256).slice(0, 16);
  // Include straight-line batches even if the program never mentions
  // their size. Only the candidate vocabulary is bounded, never a count.
  const batches = new Map();
  for (const h of plan.handlers) for (const r of h.routes) {
    for (const [op, sends] of Map.groupBy(r.sends, s => s.operation)) {
      if (!batches.has(op)) batches.set(op, new Map());
      const totals = batches.get(op);
      totals.set(h.from, Math.max(totals.get(h.from) ?? 0, sends.length));
    }
  }
  const totals = [...batches.values()].map(m => [...m.values()].reduce((a,b) => a + b, 0));
  const sizes = Array.from({ length: 1 + Math.min(12, Math.max(2, ...totals)) }, (_, i) => i);
  return [...new Set([...sizes, ...ns.flatMap(n => [Math.max(0, n - 1), n, n + 1])])].sort((a,b) => a - b);
}

// Generate candidates without deciding which fields represent counters,
// limits, payment identities or people. Type bounds alone are omitted.
function candidates(context, shape, operations, numbers) {
  const out = [];
  const all = Object.entries({ ...context, ...shape });
  for (const { operation, trigger } of operations) {
    const a = count(operation);
    if (trigger) out.push({ a, op: "<=", b: handled(trigger) });
    for (const n of numbers) out.push({ a, op: "<=", b: n });
    for (const [field, type] of Object.entries(shape)) {
      if (numeric(type)) for (const shift of [0, -1, 1]) out.push({ a, op: "==", b: field, shift });
    }
  }
  for (const [i, [a, type]] of all.entries()) {
    if (!saved(a)) continue;
    if (numeric(type)) {
      for (const n of numbers) {
        if (n > 0 || type !== "Nat") out.push({ a, op: ">=", b: n });
        out.push({ a, op: "<=", b: n });
      }
    }
    if (type === "Bool") for (const b of [true, false]) out.push({ a, op: "==", b });
    for (const [b, other] of all.slice(0, i)) {
      if (type !== other && !(numeric(type) && numeric(other))) continue;
      for (const op of ["==", "!="]) out.push({ a, op, b });
    }
  }
  return out;
}

function prepare(plan) {
  let header = plan.smt;
  const steps = plan.handlers.flatMap(h => h.routes.map(r => ({ h, r })));
  const methods = steps.flatMap(({ r }) => r.sends.map(s => [s.operation, s.kind]));
  const operations = [...new Map(methods)].map(([operation, kind]) => ({ operation, kind }));
  requireThat(plan.states.length <= caps.states && steps.length <= caps.paths &&
    operations.length <= caps.methods, "Inductive analysis budget exceeded");
  for (const op of operations) {
    const causes = new Set(steps.filter(s => s.r.sends.some(x => x.operation === op.operation)).map(s => answer(s.h.event)));
    const [trigger] = causes;
    // Infer a relation with the number of handled answers. Do not assume
    // the caller obeys the protocol while proving that relation.
    if (causes.size === 1 && trigger && trigger !== op.operation &&
        operations.some(o => o.operation === trigger && o.kind !== "local")) op.trigger = trigger;
  }
  for (const [i, op] of operations.entries()) {
    header += "(declare-const n" + i + " Int)\n";
    op.used = operations.some(o => o.trigger === op.operation);
    if (op.used) header += "(declare-const h" + i + " Int)\n";
  }
  const numbers = thresholds(plan);
  const states = new Map();
  let guesses = 0;
  for (const { tag, shape, slots } of plan.states) {
    const facts = candidates(plan.context, shape, operations, numbers);
    // Only an outer tag can be read unconditionally. A nested tag or
    // payload is meaningful only on paths selecting its constructor.
    for (const a of Object.keys(slots ?? {})) {
      if (/^[^#]+\.#is(Some|Ok)$/.test(a)) for (const b of [true,false]) facts.push({ a, op:"==", b });
    }
    guesses += facts.length;
    requireThat(guesses <= caps.facts, "Too many candidate facts");
    states.set(tag, { tag, excluded: true, facts });
  }
  requireThat(states.size === plan.states.length && !states.has(null), "Ambiguous state schema");
  for (const [j, step] of steps.entries()) {
    const { h, r } = step;
    requireThat(states.has(r.to) && (h.from === null || states.has(h.from)), "Unknown state");
    const pre = { ...h.vars }, post = { ...r.updates };
    for (const k of Object.keys(plan.context)) post[k] = h.vars[k];
    const assumptions = [h.domain, r.when];
    for (const [i, { operation, used }] of operations.entries()) {
      if (used) {
        const key = handled(operation), old = h.from === null ? "0" : "h" + i;
        pre[key] = old;
        post[key] = answer(h.event) === operation ? "(+ " + old + " 1)" : old;
        if (h.from !== null) assumptions.push("(>= " + old + " 0)");
      }
      const key = count(operation), start = h.from === null ? "0" : "n" + i;
      pre[key] = start;
      if (h.from !== null) assumptions.push("(>= " + start + " 0)");
      const increments = r.sends.filter(s => s.operation === operation)
        .map(s => "(ite " + s.when + " 1 0)");
      post[key] = increments.length ? "(+ " + start + " " + increments.join(" ") + ")" : start;
    }
    Object.assign(step, { pre, post, guard: and(assumptions), id: "s" + j });
  }
  return { header, states, steps, operations, numbers, guesses, terminals: new Set(plan.states.filter(s => s.terminal).map(s => s.tag)) };
}

// Initially even "this state cannot occur" is a conjecture. Seed the
// analysis only from initial decisions. Recheck every outgoing path when
// a source state loses any hypothesis, including paths back to itself.
function infer(model, check, stats) {
  const { states, steps } = model;
  let work = new Set([null]);
  while (work.size) {
    requireThat(++stats.rounds <= caps.rounds, "Induction did not converge within the round limit");
    const active = steps.filter(s => work.has(s.h.from));
    if (!active.length) break;
    work = new Set();
    const groups = Map.groupBy(active, s => s.r.to);
    let prefix = model.header;
    for (const { h, pre, guard, id } of active) {
      prefix += "(define-fun " + id + " () Bool " + and([guard, invariant(states.get(h.from), pre)]) + ")\n";
    }
    const questions = [], discard = [];
    for (const [to, incoming] of groups) {
      const state = states.get(to);
      if (state.excluded) {
        questions.push(or(incoming.map(s => s.id)));
        discard.push(() => { state.excluded = false; work.add(to); });
      }
      for (const f of state.facts) {
        questions.push(or(incoming.map(s => and([s.id, "(not " + holds(s.post, f) + ")"]))));
        discard.push(() => { state.facts = state.facts.filter(g => g !== f); work.add(to); });
      }
    }
    if (questions.length) check(prefix, questions).forEach((sat,i) => { if (sat) discard[i](); });
  }
  for (const s of states.values()) s.facts = s.excluded ? [] : compact(s.facts);
}

// Forget all intermediate solver results. Recheck just the final
// conjunction reported to the reader, on every incoming transition.
function certificate(model) {
  const { header, states, steps, operations } = model;
  const starts = steps.filter(s => s.h.from === null).map(s => s.guard);
  const refutations = steps.map(({ h, r, pre, post, guard }) => {
    const facts = [invariant(states.get(r.to), post), ...obligations(model.rules, h, r, pre)];
    const name = h.from === null ? "init" : h.from + " on " + h.event;
    const fields = Object.entries(h.vars).map(([k, v]) => v + "=" + k).join(" ");
    return "; " + name + " -> " + r.to + " at L" + r.line + "\n; " + fields +
      "\n(and " + guard + "\n     " + invariant(states.get(h.from), pre) +
      "\n     (not " + and(facts) + "))";
  });
  const counters = operations.map(({ operation, used }, i) => "; n" + i + " = " + count(operation) +
    (used ? ", h" + i + " = " + handled(operation) : "")).join("\n");
  return header + counters + "\n; Is there an abstract initial decision? Expect sat.\n" +
    "(push 1)\n(assert " + or(starts) + ")\n(check-sat)\n(pop 1)\n" +
    "; Can init or any step break the final conjunction? Expect unsat.\n" +
    "(assert (or\n" + refutations.join("\n") + "\n))\n(check-sat)\n";
}

export function induct(plan, out) {
  const model = prepare(plan);
  const { states, operations, guesses, steps } = model;
  const stats = { paths: steps.length, guesses, rounds: 0, checks: 0 };
  const check = solver(stats);
  const version = invoke("z3", ["--version"]);
  infer(model, check, stats);
  model.rules = prerequisites(model, check, stats);
  const script = certificate(model);
  requireThat(script.length < caps.bytes, "Inductive certificate too large");
  const reply = invoke("z3", ["-in", "-smt2", "-T:8"], script);
  requireThat(reply.replaceAll("\r", "") === "sat\nunsat", "Failed to certify the final inductive facts");
  const proof = { digest: hash(script), solver: version, expected: ["sat","unsat"] };
  if (out) {
    proof.file = "induction.smt2";
    writeFileSync(join(out, proof.file), script, { flag: "wx" });
  }
  const all = [...states.values()];
  const requests = operations.map(({ operation, kind }) => {
    const maxima = all.filter(s => !s.excluded).map(s => s.facts.find(f => f.a === count(operation) && f.op === "<=" && Number.isSafeInteger(f.b))?.b);
    const counters = all.flatMap(s => s.facts.filter(f => f.a === count(operation) && f.op === "==")
      .map(f => ({ state: s.tag, field: f.b, shift: f.shift })));
    return { operation, kind, upperBound: maxima.length && maxima.every(Number.isSafeInteger) ? Math.max(...maxima) : null, counters };
  });
  // The inference covers even spurious answers. A bound using one
  // handled answer per request has a different premise. Keep it separate.
  for (const { operation, trigger } of operations) {
    if (!trigger || !all.every(s => s.excluded || s.facts.some(f =>
      f.a === count(operation) && f.op === "<=" && f.b === handled(trigger)))) continue;
    const n = requests.find(r => r.operation === trigger).upperBound;
    const item = requests.find(r => r.operation === operation);
    if (n !== null && (item.upperBound === null || n < item.upperBound)) item.withSingleReply = { trigger, upperBound: n };
  }
  const checks = { checks: 0 };
  const solve = script => invoke("z3", ["-in","-smt2","-T:8"], script);
  const evaluation = evaluations(plan, model, solver(checks), solve, out, proof.digest);
  stats.evaluationChecks = checks.checks;
  const progress = { checks: 0 };
  const ranked = ranking(plan, model, solver(progress), solve, out, proof.digest);
  ranked.checks = progress.checks;
  return { status: "proved", digest: plan.digest, proof, stats, requests, states: all, prerequisites: model.rules, evaluation, ranking: ranked, gaps: plan.gaps,
    outgoing: outgoing(model, solver({ checks: 0 }), solve, out, proof.digest, plan.constants),
    scope: "All successful decisions from fresh starts on validated values and safe clocks, including replay. Counts refer to new requests queued by the program.",
    limits: [
      "The compiler, scalar translation and Z3 are trusted. No migration, host delivery or recipient commit is proved.",
      "The initial domain can include invalid values and failed decisions. Existence of an actual start or path is not proved.",
      "Prerequisites are necessary only in the indicated handler. They can be incomplete and never establish sufficiency.",
      "A missing bound is inconclusive. A finite upper bound need not be tight. The withSingleReply bound assumes at most one handled reply per queued request on its trigger. Repetition results list their own assumptions.",
    ] };
}

// Optional for interactive inspection. Absence of a solver cannot
// confer a proof. CI requires and tests these certificates separately.
export function sourceFacts(compiler, file, out) {
  try {
    return induct(inductionPlan(compiler, file), out);
  } catch (error) {
    return { status: "unverified", error: error.message.slice(0, 300) };
  }
}
