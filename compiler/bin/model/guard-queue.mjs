// A Writer owns one or two calls until a local reply commits. Relate the
// saved frame to the actual assignment. Check that relation on every old
// decision *before* using it to restrict the possible remote requests.
import { advancePrefix } from "../core/batch.mjs";
import { eq as equal, implies, not, sourceSteps } from "../core/graph.mjs";
import { inductiveStep } from "../core/preservation.mjs";
import { isolated } from "../core/solver.mjs";
import { and, or } from "./induction-logic.mjs";
import { requireThat, wireKey } from "./load.mjs";
import { activePayload } from "./prerequisites.mjs";
import { atoms, priorTerm as old } from "./source-product.mjs";

const tail = "queue.tail.#isSome";
const wire = (key, root) => [root, ...key.split(".").slice(1).map(wireKey)].join(".");

// Suggest aliases from the first chain of copies reaching each state.
// This is only a guess. An omitted or contradictory assignment on any
// retry, branch or subsequent queue advance must invalidate the proof.
function aliases(plan, initial) {
  const byState = new Map([[null, initial]]);
  for (const [from, mapping] of byState) {
    for (const h of plan.handlers) if (h.from === from) {
      const input = new Map(mapping.map(([field, slot]) => [h.vars[field], slot]));
      for (const r of h.routes) {
        if (r.localReplies.length || byState.has(r.to)) continue;
        const next = [];
        for (const [field, term] of Object.entries(r.updates)) {
          if (input.has(term)) next.push([field, input.get(term)]);
        }
        byState.set(r.to, next);
      }
    }
  }
  return byState;
}

// The program may use a different name for any saved field. Only an
// actual Some makes its payload observable. A missing post-state term
// cannot establish an equality, even if the other side is unconstrained.
function invariant(mapping, fields, queue) {
  return and((mapping ?? []).map(([key, slot]) => {
    const claim = fields[key] && queue[slot] ? activePayload(fields, [key], equal(fields[key], queue[slot])) : "false";
    return implies(activePayload(queue, [slot], "true"), claim);
  }));
}

function advance(queue) {
  const columns=Object.keys(queue).filter(k=>k.startsWith("queue.tail.#Some"))
    .map(k=>[k.replace("queue.tail.#Some","queue.head"),k]);
  return advancePrefix(queue,"true",{tail,columns});
}

function read(fields, root) {
  const data = Object.create(null);
  for (const [key, value] of Object.entries(fields)) {
    const path = wire(key, root);
    requireThat(!Object.hasOwn(data, path), "Ambiguous Writer field");
    data[path] = value;
  }
  return data;
}

export function queueCertificate(plan, { query, operation, readonly }, at) {
  requireThat(plan.states.length <= 96 && plan.handlers.length <= 512 &&
    plan.handlers.reduce((n, h) => n + h.routes.length, 0) <= 1024, "Writer proof budget exhausted");
  const { strings, translate } = atoms(plan.strings, query.strings, 64);
  const inputs = Object.fromEntries(query.variables.map(v => [v.field, v.id]));
  const slots = query.variables.filter(v => v.field.startsWith("queue."));
  const queue = Object.fromEntries(slots.map(({ field }, i) => [field, "q" + i]));
  requireThat(queue[tail] && slots.every(({ field }) => field === tail ||
    /^queue\.(?:head|tail\.#Some)(?:\.[^.#]+)*$/.test(field)), "Expected scalar or record queue subjects");
  const [init, extra] = plan.handlers.filter(h => h.from === null);
  requireThat(init && !extra, "Missing or ambiguous Writer initializer");
  const initial = Object.keys(init.vars).filter(k => k.startsWith("init.")).map(k => [k, wire(k, "queue")]);
  requireThat(initial.length === slots.length && initial.every(([, k]) => queue[k]) &&
    new Set(initial.map(([, k]) => k)).size === slots.length, "Incomplete Writer input projections");
  const byState = aliases(plan, initial);
  const states = new Map(plan.states.map(s => [s.tag, s]));
  const facts = Object.fromEntries([...byState].filter(([tag]) => tag !== null));
  const starts = [], breaks = [], offers = [], lines = new Set();
  let advances = 0, bytes = plan.smt.length + query.smt.length;
  const add = (list, condition) => {
    bytes += condition.length;
    requireThat(bytes <= (4 << 20), "Writer proof budget exhausted");
    list.push(condition);
  };
  for (const {h,r,pre,post:updates,guard} of sourceSteps(plan)) {
    const state = states.get(r.to);
    requireThat(state && (h === init || states.has(h.from)), "Missing Writer state");
    const moved = r.localReplies.length > 0;
    // Entry cancels every prior Pending or Dispatched request. A local
    // answer during stay could leave a command referring to a former head.
    requireThat(!moved || (h !== init && r.entered && r.localReplies.length === 1 && r.localReplies[0] === "true"),
      "A conditional or retained local reply needs a separate queue proof");
    if (moved) advances++;
    if (state.terminal) {
      requireThat(!r.sends.length, "Writer sends on completion");
      continue;
    }
    // A committed nonterminal step must leave a waiting caller. Therefore
    // an advance on such a step consumes the first of two assignments.
    const post = moved ? advance(queue) : queue;
    const {at:when,good} = inductiveStep(invariant(byState.get(h.from),pre,queue),
      and([guard,moved ? queue[tail] : "true"]),invariant(byState.get(r.to),updates,post));
    if (h === init) add(starts, when);
    add(breaks, and([when, not(good)]));
    for (const s of r.sends) if (s.operation === operation) {
      requireThat(s.kind === (readonly ? "read" : "write"), "Writer send changed mode");
      lines.add(s.line);
      const fields = { ...post, "context.batch": h.vars["start.batch"], ...read(s.fields, "request") };
      const constraints = [old(when), old(s.when)];
      for (const { field, id, type } of query.variables) {
        // Missing send projections stay free. Inactive payloads carry no
        // data and must not be equated to unused model values.
        if (fields[field] === undefined) continue;
        const term = translate(fields[field], type === "string" ? "String" : type);
        constraints.push(implies(activePayload(inputs, [field], "true"), equal(id, term)));
      }
      add(offers, and(constraints));
    }
  }
  requireThat(starts.length && offers.length, "No active Writer issuance");
  const header = "; Assigned queue: " + JSON.stringify(queue) + "\n; Saved aliases: " + JSON.stringify(facts) + "\n" +
    old(plan.smt) + slots.map(({ type }, i) => "(declare-const q" + i + " " + (type === "boolean" ? "Bool" : "Int") + ")\n").join("") +
    "; Initial assignment, then any violation of the saved aliases. Expect sat, unsat.\n" +
    [starts, breaks].map(group => isolated(old(or(group)))).join("");
  return {
    lines: [...lines].sort((a, b) => a - b), fields: [], strings, header, assertions: [or(offers)],
    assigned: { operation: query.queue, aliases: facts, advances, sends: offers.length },
    // Before the decision only. The issuance formula above may refer to
    // an advanced queue, conditional on a local answer committing.
    ...at && { queue, before: invariant(byState.get(at.from), at.vars, queue), remaining: advance(queue) },
  };
}
