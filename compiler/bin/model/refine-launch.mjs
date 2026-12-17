// Rebuild each invariant on the original checked program. The private
// rewrite suggests a field and the states that may forward it. Neither
// the value nor the list of incoming transitions comes from the rewrite.
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { requireThat, same } from "./load.mjs";

export function launchQuery(plan, { machine, info }, q) {
  const { field, parameter, states, type } = q;
  const { init, states: blocks } = machine.source;
  const dispatch = Object.entries(blocks).flatMap(([tag, block]) =>
    Object.entries(block.on).map(([event, line]) => [tag, event, line]));
  const ordered = xs => xs.map(x => JSON.stringify(x)).sort();
  requireThat(plan.digest && info.digest === plan.digest && machine.version === 1 &&
    !machine.source.task && !machine.local && !plan.error && !plan.gaps.length &&
    same(ordered([[null, null, init], ...dispatch]), ordered(plan.handlers.map(h => [h.from, h.event, h.line]))),
    "Incomplete dispatch for a fresh field proof");
  const tags = new Set(states);
  requireThat(tags.has(q.state) && tags.size === states.length && /^saved\.\w+$/.test(field) &&
    /^start\.\w+$/.test(parameter) && ["String", "Int", "Nat", "Bool", "Instant", "Duration"].includes(type) &&
    plan.context[parameter] === type && states.every(tag => Object.hasOwn(blocks, tag) &&
      plan.states.some(s => s.tag === tag && !s.terminal && s.shape[field] === type)),
    "Different field or parameter type in a fresh field proof");

  // Init starts outside the set. An incoming edge must establish the
  // equality. Only a step already inside may use it as an induction
  // hypothesis, including a stay or re-entry. Ignore and defer preserve
  // the saved record. A replay goes through a checked handler as usual.
  const base = [], errors = [], writers = [];
  let smt = plan.smt + "; " + q.label + "\n";
  for (const h of plan.handlers) for (const r of h.routes) {
    if (!tags.has(r.to)) continue;
    const old = tags.has(h.from), start = h.vars[parameter], next = r.updates[field];
    requireThat(h.domain && h.valid && r.when && (r.entered || r.to === h.from) &&
      h.shape[parameter] === type && start && next &&
      (!old || h.shape[field] === type && h.vars[field] && h.vars[field] !== start),
      "Missing incoming field equation");
    const prior = old ? "(= " + h.vars[field] + " " + start + ")" : "true";
    if (!old) base.push(and([h.domain, h.valid, r.when]));
    // Only the non-vacuity check uses path conditions. Even a writer
    // behind an impossible guard must preserve the field equation.
    const wrong = and([prior, "(distinct " + next + " " + start + ")"]);
    const name = "wrongWriter" + writers.length;
    smt += "; " + (h.from === null ? "init" : h.from + " on " + h.event) + " L" + h.line + " -> " +
      r.to + " L" + r.line + " · prior " + prior + ", next " + next + ", parameter " + start + "\n" +
      "(define-fun " + name + " () Bool " + wrong + ")\n";
    errors.push(name);
    writers.push({ from: h.from, event: h.event, line: h.line, to: r.to, entered: r.entered, exit: r.line });
  }
  requireThat(base.length && states.every(tag => writers.some(w => w.to === tag)),
    "No incoming writer for a fresh field proof");
  smt += "; Any admissible entry from outside these states?\n(push 1)\n(assert " + or(base) +
    ")\n(check-sat)\n(pop 1)\n; Can any writer break the equality, even ignoring its guard?\n(assert " +
    or(errors) + ")\n(check-sat)\n";
  requireThat(smt.length <= 2 << 20, "Oversized fresh field proof");
  return { ...q, smt, writers };
}

export function launchQueries(compiler, pair, queries) {
  const sides = ["before", "after"];
  const facts = side => queries.filter(q => q.side === side)
    .map(({ side, label, ...fact }) => fact);
  const left = facts(sides[0]);
  requireThat(left.length && left.length <= 16 && queries.length === 2 * left.length &&
    new Set(queries.map(q => q.label)).size === queries.length && same(left, facts(sides[1])) &&
    left.every(q => q.kind === "launch-field"), "Unpaired fresh field obligations");
  const plans = pair.map(({ info }) => inductionPlan(compiler, info.file, info.digest, { events: true }));
  return queries.map(q => {
    const i = sides.indexOf(q.side);
    return launchQuery(plans[i], pair[i], q);
  });
}
