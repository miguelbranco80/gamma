// Which equations hold whenever Gamma queues a request? Each occurrence
// matters, even two sends of the same operation in a single handler.
// Omitted terms cannot prove an equality on an enabled path.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or, holds, invariant, numeric } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";

const limits = { guesses: 6000, perHandler: 512, checks: 40000, sends: 4096, names: 32, bytes: 16 << 20 };
const key = f => JSON.stringify(f);
const uniqueLines = parts => [...new Set(parts.map(p => p.send.line))].sort((a,b) => a - b);
const sent = k => k.startsWith("sent.");

// String atoms and source numbers share an SMT sort. Only the primitive
// types from the checked request declaration can distinguish them.
function* equations(out, inputs, { shifts, factors, products, quotients }) {
  const fields = Object.entries(out), prior = Object.entries(inputs);
  const offsets = [];
  for (const [i, [a, type]] of fields.entries()) {
    for (const [b, other] of [...prior, ...fields.slice(0, i)]) {
      const integers = numeric(type) && numeric(other);
      if (!integers && type !== other) continue;
      yield { a, op: "==", b };
      if (integers) offsets.push([a,b]);
    }
  }
  // Try conservation laws in each orientation. A mathematical sum here
  // says nothing about whether evaluating that sum in Gamma could fail.
  const ns = [...fields, ...prior].filter(([,t]) => numeric(t)).map(([name]) => name);
  for (const [i,a] of ns.entries()) for (const plus of ns.slice(i + 1)) for (const b of ns) {
    if (b === a || b === plus || ![a, plus, b].some(sent)) continue;
    yield { a, plus, op: "==", b };
  }
  for (const n of shifts) for (const [a,b] of offsets) {
    for (const shift of [n, -n]) yield { a, op: "==", b, shift };
  }
  for (const n of factors) for (const [x,y] of offsets) {
    for (const [a,b] of sent(y) ? [[x,y],[y,x]] : [[x,y]]) {
      if (products) yield { a, op: "==", b, factor: n };
      if (quotients) yield { a, op: "==", b, divisor: n };
    }
  }
}

function equation(vars, f) {
  if (!f.factor && !f.divisor) return holds(vars, f);
  const x = vars[f.a], y = vars[f.b];
  if (x === undefined || y === undefined) return "false";
  if (f.factor) return "(= " + x + " (* " + y + " " + f.factor + "))";
  // Division truncates toward zero. Characterize it by the remainder,
  // independently of the compiler's SMT translation of Gamma division.
  const d = f.divisor;
  return "(let ((r (- " + y + " (* " + d + " " + x + ")))) (ite (>= " + y + " 0) " +
    "(and (<= 0 r) (< r " + d + ")) (and (< (- " + d + ") r) (<= r 0))))";
}

function contexts(model) {
  const groups = new Map();
  let header = model.header, sends = 0;
  for (const s of model.steps) {
    if (!s.r.sends.length) continue;
    const { from, event, shape } = s.h;
    const pre = invariant(model.states.get(from), s.pre);
    header += "(define-fun " + s.id + " () Bool " + and([s.guard, pre]) + ")\n";
    for (const send of s.r.sends) {
      requireThat(++sends <= limits.sends, "Outgoing occurrence budget exceeded");
      const { kind, operation } = send, id = key([operation, from, event]);
      if (!groups.has(id)) groups.set(id, { from, event, operation, kind, inputs: shape, out: send.shape, parts: [] });
      const group = groups.get(id);
      requireThat(group.out && key(group.out) === key(send.shape) && key(shape) === key(group.inputs),
        "Ambiguous outgoing field types");
      const enabled = "issue" + sends;
      header += "(define-fun " + enabled + " () Bool " + and([s.id, send.when]) + ")\n";
      group.parts.push({ enabled, vars: { ...s.pre, ...send.fields }, send });
    }
  }
  return { header, groups: [...groups.values()] };
}

function infer(model, check, stats, vocabulary) {
  const { groups, header } = contexts(model);
  const questions = [];
  for (const g of groups) {
    const { parts, inputs, out } = g;
    const names = Object.keys(out);
    g.lines = uniqueLines(parts);
    g.options = [];
    const room = Math.min(limits.perHandler, limits.guesses - stats.guesses,
      Math.floor((limits.checks - stats.checks) / parts.length));
    if (names.length + Object.keys(inputs).length > limits.names || room <= 0) {
      stats.truncated++;
      continue;
    }
    // Preserve a missing field as an unknown value on that send. Dropping
    // the entire send could incorrectly certify every other occurrence.
    for (const f of equations(out, inputs, vocabulary)) {
      if (g.options.length >= room) { stats.truncated++; break; }
      g.options.push(f);
    }
    stats.guesses += g.options.length;
    stats.checks += g.options.length * parts.length;
    g.offset = questions.push(or(parts.map(p => p.enabled)));
    for (const f of g.options) {
      questions.push(or(parts.map(p => and([p.enabled, "(not " + equation(p.vars, f) + ")"]))));
    }
  }
  const answers = questions.length ? check(header, questions) : [];
  for (const g of groups) {
    g.inactive = !!g.offset && !answers[g.offset - 1];
    g.facts = g.options.filter((_,i) => !answers[g.offset + i]);
  }
  return groups;
}

// Promote only facts about the request itself and immutable starting
// fields. An "input" or "saved" field means something in one handler.
function summarize(groups) {
  const rows = [];
  for (const [operation, all] of Map.groupBy(groups, g => g.operation)) {
    const active = all.filter(g => !g.inactive);
    if (!active.length) continue;
    const { kind } = active[0];
    const sets = active.map(g => new Set(g.facts.map(key)));
    const stable = f => [f.a, f.plus, f.b].every(k => !k || sent(k) || k.startsWith("start."));
    const shared = active[0].facts.filter(f => stable(f) && sets.every(s => s.has(key(f))));
    const common = new Set(shared.map(key));
    if (shared.length) rows.push({ operation, kind, scope: "operation", lines: uniqueLines(all.flatMap(g => g.parts)), facts: shared });
    for (const g of active) {
      const facts = g.facts.filter(f => !common.has(key(f)));
      if (facts.length) rows.push({ operation, kind, scope: "handler", from: g.from, event: g.event, lines: g.lines, facts });
    }
  }
  return rows;
}

// Rebuild membership from the raw steps and final claims alone. Include
// even sends the inference considered unreachable. No candidate queries
// or helper definitions survive in this certificate.
function certificate(model, rows, requires) {
  const goals = [];
  for (const { h, r, guard, pre } of model.steps) for (const send of r.sends) {
    const vars = { ...pre, ...send.fields };
    const claims = rows.filter(row => row.operation === send.operation &&
      (row.scope === "operation" || row.from === h.from && row.event === h.event));
    const facts = claims.flatMap(row => row.facts.map(f => equation(vars, f)));
    if (!facts.length) continue;
    const name = h.from ? h.from + " on " + h.event : "init";
    const where = "; " + name + " queues " + send.operation + " at L" + send.line;
    const names = Object.entries({ ...h.vars, ...send.fields }).map(([k,v]) => v + "=" + k).join(" ");
    goals.push(where + "\n; " + names + "\n" + and([guard, invariant(model.states.get(h.from), pre), send.when, "(not " + and(facts) + ")"]));
  }
  requireThat(goals.length, "Outgoing claims without an issuing step");
  return "; Uses retained facts from induction.smt2 SHA256 " + requires + "\n" +
    model.header + "; Can any issued request violate a reported equation? Expect unsat.\n(assert (or\n" +
    goals.join("\n") + "\n))\n(check-sat)\n";
}

export function outgoing(model, check, solve, out, requires, constants = []) {
  try {
    const stats = { guesses: 0, checks: 0, truncated: 0 };
    // Limit conjectures independently of the integers in the program.
    const small = [...new Set(constants.filter(n => Number.isSafeInteger(n) && n > 1 && n <= 1_000_000))];
    const vocabulary = {
      shifts: [1, ...small.filter(n => n <= 256).slice(0, 7)], factors: small.slice(0, 8),
      products: model.header.includes("(* "), quotients: model.header.includes("(div "),
    };
    const groups = infer(model, check, stats, vocabulary);
    const rows = summarize(groups);
    const contexts = groups.map(g => {
      const missing = Object.keys(g.out).filter(k => g.parts.some(p => !Object.hasOwn(p.send.fields, k)));
      return { operation: g.operation, from: g.from, event: g.event, lines: g.lines, missing };
    });
    let proof;
    if (rows.length) {
      const script = certificate(model, rows, requires);
      requireThat(script.length < limits.bytes, "Outgoing certificate too large");
      requireThat(solve(script) === "unsat", "Failed to certify outgoing facts");
      proof = { digest: hash(script), requires, expected: ["unsat"] };
      if (out) {
        proof.file = "outgoing.smt2";
        writeFileSync(join(out, proof.file), script, { flag: "wx" });
      }
    }
    return { status: "analyzed", rows, proof, contexts, stats,
      scope: "Equalities when successful fresh decisions queue requests. Handler rows apply only to the named state and event.",
      limits: "Selected scalar fields and equations only. Sums and products use mathematical integers. Division truncates toward zero. No reachability, authorization, delivery or recipient behavior is established." };
  } catch (e) { return { status: "unverified", error: e.message.slice(0, 280) }; }
}
