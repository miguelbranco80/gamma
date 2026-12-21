// Candidate inference over a supplied transition relation. Neither the
// state encoding nor the proof of the surviving conjunction lives here.
import { spawnSync } from "node:child_process";
import { requireThat } from "./load.mjs";
import { and, or, numeric, holds, compact, invariant } from "./induction-logic.mjs";

const caps = Object.freeze({ paths: 1024, states: 96, methods: 12, facts: 8000, rounds: 128, checks: 40000, bytes: 16 << 20 });
const count = name => "queued(" + name + ")";
const handled = name => "handled(" + name + ")";
const saved = name => name === "saved" || name.startsWith("saved.");

function invoke(command, args, input) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 12000, maxBuffer: caps.bytes, input });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), r.stderr.trim() || command + " did not complete");
  return r.stdout.trim();
}

function solver(counters) {
  return function check(prefix, questions, { candidates = false } = {}) {
    requireThat((counters.checks += questions.length) <= caps.checks, "Too many inductive checks");
    const body = prefix + questions.map(x => "(push 1)\n(assert " + x + ")\n(check-sat)\n(pop 1)\n").join("");
    requireThat(body.length < caps.bytes, "Inductive query too large");
    const answers = invoke("z3", ["-in", "-smt2", "-T:8"], body).split(/\r?\n/);
    // Candidate pruning only. Discard an unresolved guess, including
    // unasked questions after a timeout. Certification still requires
    // exact answers for the final conjunction over every incoming step.
    const partial = candidates && answers.at(-1) === "timeout" && answers.length <= questions.length;
    if (partial) answers.pop();
    const decided = x => x === "sat" || x === "unsat";
    requireThat((partial || answers.length === questions.length) && answers.some(decided) &&
      answers.every(x => decided(x) || (candidates && x === "unknown")),
      "Inductive solver returned an incomplete answer");
    return questions.map((_,i) => decided(answers[i]) ? answers[i] === "sat" : null);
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
function candidates(context, shape, operations, numbers, include = saved) {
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
    if (!include(a)) continue;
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

// Initially even "this state cannot occur" is a conjecture. Seed the
// analysis only from initial decisions. Recheck every outgoing path when
// a source state loses any hypothesis, including paths back to itself.
function infer(model, check, stats, work = new Set([null])) {
  const { states, steps } = model;
  while (work.size) {
    requireThat(++stats.rounds <= caps.rounds, "Induction did not converge within the round limit");
    const active = steps.filter(s => work.has(s.h.from));
    if (!active.length) break;
    // Shorten only the premise. A weaker bound still needs its own
    // check, since it may survive after a stronger one is refuted.
    const premises = new Map();
    for (const tag of work) {
      const state = states.get(tag);
      if (state) premises.set(tag, { ...state, facts: compact(state.facts) });
    }
    work = new Set();
    const groups = Map.groupBy(active, s => s.r.to);
    let prefix = model.header;
    for (const { h, pre, guard, id } of active) {
      // Share each premise across the batch. A zero-argument define-fun
      // expands the entire conjunction again in every candidate check.
      const enabled = and([guard, invariant(premises.get(h.from), pre)]);
      prefix += "(declare-const " + id + " Bool)\n(assert (= " + id + " " + enabled + "))\n";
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
    if (questions.length) check(prefix, questions, { candidates:true }).forEach((sat,i) => {
      if (sat === null) stats.unresolved = (stats.unresolved ?? 0) + 1;
      if (sat !== false) discard[i]();
    });
  }
  for (const s of states.values()) s.facts = s.excluded ? [] : compact(s.facts);
}

// Search supplies hypotheses only. Consumers must prove the final
// conjunction against their own entry and step relation.
export function proposeRelations(model, { initial = {}, refine, conclude } = {}) {
  const guesses = [...model.states.values()].reduce((n,s) => n + s.facts.length, 0);
  requireThat(model.steps.length <= caps.paths && guesses <= caps.facts, "Relation inference budget exceeded");
  const stats = { paths: model.steps.length, guesses, rounds: 0, checks: 0, ...initial };
  const check = solver(stats);
  infer(model, check, stats);
  if (refine?.(model,stats)) {
    // A new hypothesis must survive every edge, even an old self-loop.
    infer(model, check, stats, new Set([null,...model.states.keys()]));
  }
  conclude?.(model,check,stats);
  return stats;
}

export { candidates as relationCandidates, thresholds as countThresholds };
export { caps, count, handled, saved, invoke, solver, infer };
