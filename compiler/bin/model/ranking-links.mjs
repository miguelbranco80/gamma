// A repeated route needs a predecessor with the right saved value,
// both at its first visit and infinitely often. Two independent copies
// keep old inputs, current inputs and the two clocks distinct.
import { and, or, numeric } from "./induction-logic.mjs";
import { flag, any } from "./ranking-graph.mjs";

const fresh = text => text.replace(/\b[txnh]\d+\b/g, x => "next_" + x);
const visited = e => "visited_" + e.id;
const order = e => "first_" + e.id;

function support(edges, links) {
  if (!links.length) return { declarations: "", condition: "true" };
  const rules = [];
  let declarations = "";
  for (const e of edges) {
    declarations += "(declare-const " + visited(e) + " Bool)\n(declare-const " + order(e) + " Int)\n";
  }
  for (const e of links) {
    const previous = e.after.map(id => ({ id }));
    // On a suffix with finitely occurring routes removed, at least
    // one preceding route also recurs. Init cannot recur.
    rules.push("(=> " + flag(e) + " " + any(previous) + ")");
    if (e.initial) continue;
    // Even a self-sustaining cycle requires a first visit from
    // outside the cycle. First-visit numbers cannot descend forever
    // within a finite set. Unchecked routes may be visited freely.
    rules.push("(=> " + flag(e) + " " + visited(e) + ")");
    const first = previous.map(p => "(and " + visited(p) + " (< " + order(p) + " " + order(e) + "))");
    rules.push("(=> " + visited(e) + " " + or(first) + ")");
  }
  return { declarations, condition: and(rules) };
}

// One source route can hide several updates, e.g. in a let expression.
// For a field that moves in different directions, try splitting by a
// few of its input values. Keep the residual range. Recheck that every
// possible source transition still belongs to at least one case.
export function split(plan, model, edges, rows, results, check, obligations) {
  const values = [...new Set([0, 1, ...plan.constants])]
    .filter(n => Number.isSafeInteger(n) && n >= 0).sort((a,b) => a - b).slice(0, 8);
  let space = Math.min(64, 256 - edges.length);
  const groups = new Map(), tests = [];
  for (const { e, field, a, offset } of rows) {
    if (space < values.length) break;
    if (groups.has(e) || results.slice(offset, offset + 3).filter(Boolean).length < 2) continue;
    const terms = values.map(n => "(= " + a + " " + n + ")");
    const cases = [...terms, "(not " + or(terms) + ")"].map((term, i) => {
      const cut = i === values.length ? { field, except: values } : { field, equals: values[i] };
      const before = and([e.before, term]);
      return { id: e.id + "_case" + i, cut, before, index: tests.push(before) - 1 };
    });
    groups.set(e, cases);
    space -= terms.length;
  }
  if (!tests.length) return false;
  const possible = check(model.header, tests);
  const replacement = edges.flatMap(e => {
    const cases = groups.get(e)?.filter(c => possible[c.index]);
    if (!cases || cases.length < 2) return [e];
    const all = or(cases.map(c => c.before));
    obligations.push("; complete partition of " + e.id + "\n" + and([e.before, "(not " + all + ")"]));
    return cases.map(c => ({ ...e, id: c.id, cut: c.cut, before: c.before }));
  });
  if (replacement.length === edges.length) return false;
  edges.splice(0, edges.length, ...replacement);
  return true;
}

export function adjacency(plan, model, edges, check, obligations) {
  const shapes = new Map(plan.states.map(s => [s.tag, s.shape]));
  const starts = model.steps.filter(s => s.h.from === null).map(s =>
    ({ id: s.id, to: s.r.to, before: s.guard, post: s.post, init: true }));
  const incoming = Map.groupBy([...starts, ...edges.filter(e => !e.excluded)], e => e.to);
  const pairs = [], tests = [];
  let skipped = 0;
  for (const next of edges) {
    if (next.excluded) continue;
    const keys = Object.entries(shapes.get(next.from)).filter(([,t]) => numeric(t)).map(([k]) => k);
    if (!keys.length) continue;
    for (const prior of incoming.get(next.from) ?? []) {
      const ties = keys.filter(k => prior.post[k] && next.pre[k])
        .map(k => "(= " + prior.post[k] + " " + fresh(next.pre[k]) + ")");
      let index;
      if (ties.length && tests.length < 512) {
        index = tests.push(and([prior.before, fresh(next.before), ...ties])) - 1;
      } else skipped++;
      // A missing term or a budget limit can only add possible pairs.
      pairs.push({ prior, next, index });
    }
  }
  const second = fresh(model.header);
  const possible = tests.length ? check(model.header + second, tests) : [];
  const links = [], bad = [];
  for (const [e, candidates] of Map.groupBy(pairs, p => p.next)) {
    const allowed = [];
    for (const { prior, index } of candidates) {
      if (index === undefined || possible[index]) allowed.push(prior);
      else bad.push("; incompatible consecutive routes " + prior.id + " -> " + e.id + "\n" + tests[index]);
    }
    if (allowed.length === candidates.length) continue;
    links.push({ id: e.id, initial: allowed.some(s => s.init), after: allowed.filter(s => !s.init).map(s => s.id) });
  }
  obligations.push(...bad);
  return { links, checked: tests.length, skipped, incompatible: bad.length, header: bad.length ? second : "",
    ...support(edges, links) };
}
