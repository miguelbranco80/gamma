// Look only at the handler routes occurring infinitely often. There are
// finitely many routes. After some point every remaining step belongs to
// this nonempty set, so its incident tags are strongly connected.
//
// Conversely a connected set in this abstraction need not be executable.
// This test is useful only in the UNSAT direction.
import { and, or } from "./induction-logic.mjs";

export const flag = s => "again_" + s.id;
export const any = edges => or(edges.map(flag));
const def = (name, term) => "(define-fun " + name + " () Bool " + term + ")\n";

// Two distance labels per active tag. The first strictly falls when
// following some edge backwards to the root. The second does the same
// going forwards. Any strongly connected set admits such labels, for
// example shortest distances to and from any one of its tags.
export function recurrence(edges) {
  const states = new Map([...new Set(edges.flatMap(s => [s.from, s.to]))].map((tag, i) => [tag, i]));
  let header = "(declare-const root Int)\n";
  for (const e of edges) {
    header += "; " + e.from + " on " + e.event + " -> " + e.to + " at L" + e.line + "\n";
    header += "(declare-const " + flag(e) + " Bool)\n";
  }
  const roots = [], connected = [];
  for (const [tag, i] of states) {
    const active = "active_" + i;
    header += def(active, any(edges.filter(s => s.from === tag || s.to === tag)));
    header += "(declare-const in_" + i + " Int)\n(declare-const out_" + i + " Int)\n";
    roots.push("(and (= root " + i + ") " + active + ")");
    const toward = (dir, side, other) => or(edges.filter(s => s[side] === tag).map(s =>
      "(and " + flag(s) + " (< " + dir + states.get(s[other]) + " " + dir + i + "))"));
    connected.push("(=> (and " + active + " (distinct root " + i + ")) " +
      and([toward("in_", "to", "from"), toward("out_", "from", "to")]) + ")");
  }
  return header + def("connected", and([or(roots), ...connected]));
}

// With one handled reply per request, #queued - #handled stays
// nonnegative on every prefix. If some recurring steps decrease it,
// some recurring step must be able to increase it. A possible send is
// enough here, including inside a branch we cannot decide. Two new
// requests in the very same handler can replenish this supply.
function balance(edges, take, supply) {
  const decrease = [], increase = [];
  for (const e of edges) {
    const upper = supply(e) - (take(e) ? 1 : 0);
    if (upper < 0) decrease.push(e);
    if (upper > 0) increase.push(e);
  }
  if (decrease.length) return "(=> " + any(decrease) + " " + any(increase) + ")";
}

export function conditions(plan, operations, edges) {
  const assumptions = [];
  const add = (expr, info) => { if (expr) assumptions.push({ expr, ...info }); };
  for (const { operation } of operations) {
    add(balance(edges, e => e.event.startsWith(operation + "::"),
      e => e.r.sends.filter(s => s.operation === operation).length), { kind: "reply", operation });
  }
  // A deferred alarm might be handled in a different state. Include
  // every entry that arms this event, however long ago it happened.
  for (const [event, timers] of Map.groupBy(plan.timers, t => t.event)) {
    const arms = timers.map(t => t.state);
    add(balance(edges, e => e.event === event, e => Number(e.r.entered && arms.includes(e.to))),
      { kind: "timer", event, arms });
  }
  for (const event of plan.callers) {
    // Timer tags are reserved for the clock, even if also declared.
    if (plan.timers.some(t => t.event === event)) continue;
    const steps = edges.filter(e => e.event === event);
    if (steps.length) add("(not " + any(steps) + ")", { kind: "caller", event });
  }
  const events = new Set(plan.handlers.map(h => h.event).filter(Boolean));
  for (const { operation, kind } of operations) {
    if (kind === "local") continue;
    const prefix = operation + "::";
    const loss = ["TimedOut", ...(kind === "write" ? ["UncertainCrash"] : [])].map(t => prefix + t);
    const losses = edges.filter(e => loss.includes(e.event));
    const answers = [...events].filter(e => e.startsWith(prefix) && !loss.includes(e) && e !== prefix + "Expired");
    // Do not invent an answering service for a loss-only operation.
    if (!losses.length || !answers.length) continue;
    const replies = edges.filter(e => answers.includes(e.event));
    add("(=> " + any(losses) + " " + any(replies) + ")",
      { kind: "service", operation, losses: [...new Set(losses.map(e => e.event))], answers });
  }
  return assumptions;
}
