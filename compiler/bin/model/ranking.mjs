// Search for a necessary condition on the set of infinitely recurring
// source decisions. No fairness is assumed in the first two rows.
// No time bound, accepting state or next successful input is inferred.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or, invariant, numeric } from "./induction-logic.mjs";
import { flag, any, recurrence, conditions } from "./ranking-graph.mjs";
import { adjacency, split } from "./ranking-links.mjs";
import { absence } from "./ranking-absence.mjs";
import { hash, requireThat } from "./load.mjs";

const levels = ["control", "rank", "sequence", "protocol", "callers", "service"];
const at = { reply: "protocol", timer: "protocol", caller: "callers", service: "service" };
const lt = (a,b) => "(< " + a + " " + b + ")";
const refute = (e, test) => and([e.before, test]);

// If a bounded strict increase occurs infinitely often in an integer
// sequence, some step must be able to undo it infinitely often. The
// opposite direction works too. A different earlier bound is fine on
// each strict edge as long as it is fixed within the instance.
function ranks(plan, model, edges, check, obligations, refined = false) {
  // A Boolean is bounded by construction. A top-level Option or Result
  // also has a bit in every concrete saved value. A nested tag below an
  // absent constructor has no such value. Never rank that projection.
  const shapes = new Map(plan.states.map(s => [s.tag, {
    ...s.shape, ...Object.fromEntries(Object.entries(s.slots ?? {})
      .filter(([k]) => /^[^#]+\.#is(Some|Ok)$/.test(k))),
  }]));
  const bounds = [...new Set([...model.numbers, ...plan.constants])]
    .filter(b => Number.isSafeInteger(b) && b >= 0 && b < Number.MAX_SAFE_INTEGER).sort((a,b) => a - b).slice(0, 32);
  const context = Object.keys(plan.context).filter(k => numeric(plan.context[k]));
  const probes = [], rows = [];
  // Reserve space for the integer checks on large records.
  let bitsLeft = 4000 - edges.reduce((n,e) =>
    n + Object.values(shapes.get(e.from)).filter(numeric).length, 0);
  for (const e of edges) {
    if (e.excluded) continue;
    for (const [field, type] of Object.entries(shapes.get(e.from))) {
      const type2 = shapes.get(e.to)[field], bit = type === "Bool" && type2 === "Bool";
      if (!bit && (!numeric(type) || !numeric(type2))) continue;
      if (!e.pre[field] || !e.post[field]) continue;
      if (bit && bitsLeft-- <= 0) continue; // no equality inferred for a missing update
      requireThat(probes.length < 12000, "Too many scalar recurrence checks");
      const amount = x => bit ? "(ite " + x + " 1 0)" : x;
      const a = amount(e.pre[field]), b = amount(e.post[field]);
      rows.push({ e, field, bit, a, b, offset: probes.length });
      probes.push(...[lt(a,b), lt(b,a), "(= " + a + " " + b + ")"].map(t => refute(e, t)));
    }
  }
  if (!rows.length) return [];
  const results = check(model.header, probes), tests = [];
  if (!refined && split(plan, model, edges, rows.filter(r => !r.bit), results, check, obligations)) {
    return ranks(plan, model, edges, check, obligations, true);
  }
  for (const r of rows) {
    const i = r.offset;
    if (results[i + 2] || results[i] === results[i + 1]) continue;
    const up = results[i];
    const limits = r.bit ? [up ? 0 : 1] : [...(up ? bounds : [0]), ...context];
    r.options = limits.map(bound => {
      requireThat(tests.length < 16000, "Too many scalar recurrence bounds");
      const value = typeof bound === "number" ? String(bound) : r.e.pre[bound];
      const bad = refute(r.e, up ? lt(value,r.a) : lt(r.a,value));
      return { bound, bad, index: tests.push(bad) - 1 };
    });
  }
  if (!tests.length) return [];
  const answers = check(model.header, tests), rules = [];
  for (const group of Map.groupBy(rows, r => r.bit + ":" + r.field).values()) {
    const { field, bit } = group[0];
    for (const up of [true,false]) {
      const follows = new Set(), strict = [], certify = [];
      for (const { e, a, b, offset, options } of group) {
        if (results[offset + (up ? 1 : 0)]) continue;
        follows.add(e);
        certify.push(refute(e, up ? lt(b,a) : lt(a,b)));
        const chosen = options?.find(o => !answers[o.index]);
        if (!chosen) continue;
        strict.push({ id: e.id, bound: chosen.bound });
        certify.push(refute(e, "(= " + a + " " + b + ")"), chosen.bad);
      }
      if (!strict.length) continue;
      const direction = up ? "increasing" : "decreasing";
      obligations.push("; " + direction + " " + field + "\n" + or(certify));
      const escape = edges.filter(e => !follows.has(e));
      rules.push({ field, ...(bit && { bit }), direction, strict, covered: [...follows].map(e => e.id),
        expr: "(=> " + any(strict) + " " + any(escape) + ")" });
    }
  }
  return rules.sort((a,b) => Number(!!a.bit) - Number(!!b.bit));
}

function graphFor(edges, measures, sequence, conditions, redundant = []) {
  let graph = recurrence(edges) + sequence.declarations;
  const terms = ["connected", "(not " + any(edges.filter(e => e.excluded)) + ")"];
  for (const level of levels) {
    if (level === "rank") terms.push(...measures.map(r => r.expr));
    if (level === "sequence") terms.push(sequence.condition);
    for (const c of conditions.filter(c => at[c.kind] === level)) {
      // If all earlier conditions already rule out this pattern, we
      // can drop the corresponding assumption before certification.
      redundant.push(and([...terms, "(not " + c.expr + ")"]));
      graph += "; " + c.kind + " " + (c.operation ?? c.event) + " requires " + c.expr + "\n";
      terms.push(c.expr);
    }
    graph += "(define-fun " + level + " () Bool " + and(terms) + ")\n";
    terms.splice(0, terms.length, level);
  }
  return graph;
}

function analyze(plan, model, check, solve, out, induction) {
  const edges = [];
  for (const { id, guard, h, r, pre, post } of model.steps) {
    if (h.from === null || model.terminals.has(r.to)) continue;
    const before = and([guard, invariant(model.states.get(h.from), pre)]);
    edges.push({ id, from: h.from, event: h.event, to: r.to, line: r.line, before, r, pre, post });
  }
  requireThat(edges.length <= 256, "Too many nonterminal routes for recurrence analysis");
  const feasible = edges.length ? check(model.header, edges.map(e => e.before)) : [];
  const obligations = [];
  for (const [i, e] of edges.entries()) {
    e.excluded = !feasible[i];
    if (e.excluded) obligations.push("; excluded " + e.id + "\n" + e.before);
  }
  const measures = ranks(plan, model, edges, check, obligations);
  const sequence = adjacency(plan, model, edges, check, obligations);
  const tests = [];
  const candidates = conditions(plan, model.operations, edges);
  const graph = graphFor(edges, measures, sequence, candidates, tests);

  // Edges are intentionally independent. Forcing a common valuation of
  // the data on different visits could make a real loop disappear.
  const questions = levels.flatMap(level => edges.map(e => and([level, flag(e)])));
  const possible = questions.length ? check(graph, [...questions, ...tests]) : [];
  const conditionsUsed = candidates.filter((_, i) => possible[questions.length + i]);
  const steps = edges.map(({ id, from, event, to, line, excluded, r, cut }, i) => ({
    id, from, event, to, line, excluded, entered: r.entered, ...(cut ? { cut } : {}),
    possibleSends: r.sends.map(s => s.operation),
    alarms: r.entered ? plan.timers.filter(t => t.state === to).map(t => t.event) : [],
    finite: levels.find((_, n) => !possible[n * edges.length + i]) ?? null,
  }));
  const sufficient = levels.find((_, n) => steps.every(e => e.finite && levels.indexOf(e.finite) <= n)) ?? null;
  for (const level of levels) {
    const finite = steps.filter(e => e.finite === level);
    if (finite.length) obligations.push("; finite at " + level + "\n" + and([level, any(finite)]));
  }
  // Recheck the whole graph as well as each claimed individual result.
  if (sufficient) obligations.push("; all successful handlers finite\n" + sufficient);
  const evidence = graphFor(edges, measures, sequence, conditionsUsed);
  let missing, absenceGap;
  if (!sufficient || sufficient === "service") {
    // A resource limit on the extra search must not discard earlier
    // proofs. Only import a complete set of the new obligations.
    const extra = [];
    try {
      const candidate = absence(model, edges, steps, measures, conditionsUsed, evidence, check, extra);
      if (candidate && extra.join("\n").length < (4 << 20)) {
        obligations.push(...extra);
        missing = candidate;
      } else if (candidate) absenceGap = "Answer count evidence too large";
    } catch (e) { absenceGap = e.message.slice(0,280); }
  }
  let proof;
  if (obligations.length) {
    const script = "; Uses induction.smt2 SHA256 " + induction + "\n" + model.header + sequence.header +
      evidence +
      "; Can any scalar obligation fail or prohibited route recur? Expect unsat.\n(assert (or\n" +
      obligations.join("\n") + "\n))\n(check-sat)\n";
    requireThat(script.length < (16 << 20), "Recurrence certificate too large");
    requireThat(solve(script) === "unsat", "Failed to certify handler recurrence results");
    proof = { digest: hash(script), requires: induction, expected: ["unsat"] };
    if (out) {
      proof.file = "ranking.smt2";
      writeFileSync(join(out, proof.file), script, { flag: "wx" });
    }
  }
  const strip = ({ expr, ...rest }) => rest;
  const { links, checked, incompatible, skipped } = sequence;
  return { status: !sufficient ? "open" : ["control","rank","sequence"].includes(sufficient) ? "proved" : "conditional",
    sequence: { links, checked, incompatible, skipped },
    ...(missing && { absence: missing }), ...(absenceGap && { absenceGap }),
    sufficient, terminals: [...model.terminals], steps, measures: measures.map(strip), assumptions: conditionsUsed.map(strip), proof,
    scope: "One instance from a fresh start. Count each committed handler, including stay and replay. Each nonterminal route with a finite level can occur only finitely often under that level and earlier ones.",
    levels: {
      control: "Control flow and previously proved facts. No delivery assumptions.",
      rank: "Also use bounded changes of saved integers, flags and constructor tags. No delivery assumptions.",
      sequence: "Also exclude impossible adjacent routes using saved integers. No delivery assumptions.",
      protocol: "On every prefix, handled replies must not exceed queued requests per listed route. Handled alarms must not exceed armings per listed alarm name.",
      callers: "Additionally require finitely many handled caller inputs of the listed kinds.",
      service: "Additionally require infinitely many handled losses on each listed route to imply infinitely many handled answers there. Expiry does not count.",
    },
    limits: [
      "No guarantee of termination, next successful handler, timer delivery, elapsed time, recipient behavior or behavior after migration.",
      "A stopped sequence can mean waiting forever or a rejected step. Ignored inputs and postponing delivery do not count as successful handlers.",
      "An open row is inconclusive. Unknown data, untracked replies and mutually incompatible branches can all admit extra loops.",
    ] };
}

export function ranking(...args) {
  try { return analyze(...args); }
  catch (e) { return { status: "unverified", error: e.message.slice(0, 280) }; }
}
