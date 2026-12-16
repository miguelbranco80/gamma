import assert from "node:assert/strict";
import { limits } from "./archive.mjs";

const occurrences = (names, op) => names.filter(name => name === op).length;
const cost = (edge, op) => occurrences(edge.sends, op);
const loss = (edge, op) => edge.event === op + "::TimedOut" || edge.event === op + "::UncertainCrash";
const natural = n => Number.isSafeInteger(n) && n >= 0;

// Reconstruct the exact vertex at every witness step from its label.
// Two snapshots with the same state tag need not be interchangeable.
function path(g, witness, op) {
  const { trace, tags } = witness;
  assert.ok(Array.isArray(trace) && trace.length && trace.length <= 2 * g.vertices.length + 1, "witness length");
  assert.deepEqual(tags, [...new Set(trace.map(t => t.state))].sort(), "witness tags");
  const root = g.starts.find(s => s.label === trace[0].action);
  assert.ok(root, "invalid initial action");
  const steps = [{ at: root.at, count: occurrences(root.sends, op) }];
  assert.deepEqual(trace[0], { state: g.vertices[root.at].tag, action: root.label, event: "Init", line: null });
  for (const { state, action, event, line } of trace.slice(1)) {
    const { at, count } = steps.at(-1);
    const id = g.outgoing[at].get(action), edge = g.edges[id];
    assert.ok(edge && edge.event === event && g.vertices[edge.dst].tag === state, "invalid witness edge " + action);
    assert.ok(line === null || (natural(line) && line > 0), "invalid source location");
    steps.push({ at: edge.dst, count: count + cost(edge, op), id });
  }
  return steps;
}

function finite(g, { operation: op, remaining: r, maxSends, witness }, steps) {
  assert.equal(witness.cycleStart, null, "unexpected cycle for a finite maximum");
  // A finite optimum has a simple attaining path. Charge each of its
  // (at most V-1) edges the largest observed number of fresh requests.
  const cap = (g.vertices.length - 1) * g.edges.reduce((n, e) => Math.max(n, cost(e, op)), 0);
  assert.ok(natural(maxSends) && maxSends <= steps[0].count + cap, "invalid finite maximum");
  assert.ok(Array.isArray(r) && r.length === g.vertices.length &&
    r.every(n => natural(n) && n <= cap), "bad remaining table for " + op);
  assert.equal(steps[0].count + r[steps[0].at], maxSends, "initial count and rank for " + op);
  for (const root of g.starts)
    assert.ok(occurrences(root.sends, op) + r[root.at] <= maxSends, "initial count exceeds maximum for " + op);
  assert.equal(steps.at(-1).count, maxSends, "witness does not attain the maximum for " + op);
  const parents = g.vertices.map(() => []);
  for (const e of g.edges) {
    const required = r[e.dst] + cost(e, op);
    assert.ok(required <= r[e.src], "rank fails at " + e.label + " for " + op);
    if (required === r[e.src]) parents[e.dst].push(e.src);
  }
  // A non-minimal rank may still give the right answer from the start.
  // Require an attaining suffix from EVERY vertex, including zero-cost SCCs.
  const tight = new Set(r.keys().filter(i => r[i] === 0));
  for (const s of tight) for (const p of parents[s]) tight.add(p);
  assert.equal(tight.size, r.length, "non-tight remaining table for " + op);
}

function checkLoss(g, { operation: op, kind, reissueAfterLoss: example }) {
  // Mark vertices after any loss, including an issue in that same action.
  // All edge sources have already been checked reachable.
  const after = new Set(g.edges.filter(e => loss(e, op)).map(e => e.dst));
  for (const s of after) for (const id of g.outgoing[s].values()) after.add(g.edges[id].dst);
  const expected = kind === "write" && g.edges.some(e => cost(e, op) && (loss(e, op) || after.has(e.src)));
  if (!expected) {
    assert.equal(example, null, "unexpected reissue witness for " + op);
    return;
  }
  assert.ok(example && example.cycleStart === null, "missing reissue witness for " + op);
  const steps = path(g, example, op);
  assert.ok(steps.at(-1).count >= 2 && cost(g.edges[steps.at(-1).id], op) &&
    steps.slice(1).some(step => loss(g.edges[step.id], op)), "invalid reissue witness for " + op);
}

export function certificates(g, { automatic }) {
  const requests = automatic.requests;
  assert.deepEqual(requests.map(r => r.operation).sort(), g.operations, "missing or duplicate request certificate");
  const checked = requests.map(row => {
    const { operation: op, kind, issueActions, maxSends, remaining, witness } = row;
    const [service, method, lane] = op.split(".");
    assert.equal(row.lane, lane, "lane for " + op);
    assert.equal(row.method, lane ? service + "." + method : undefined, "adapter method for " + op);
    assert.ok(["local", "read", "write"].includes(kind));
    const weights = new Map(g.edges.filter(e => cost(e, op)).map(e => [e.label, cost(e, op)]));
    for (const root of g.starts)
      if (root.sends.includes(op)) weights.set(root.label, occurrences(root.sends, op));
    const named = new Set(weights.keys());
    assert.deepEqual(issueActions, [...named].sort(), "TLA+ issue actions for " + op);
    // Older archives had unit weights and no concurrent copies.
    const prior = Object.fromEntries(issueActions.map(a => [a, 1]));
    assert.deepEqual(row.issueCounts ?? prior, Object.fromEntries(weights), "wrong issue counts for " + op);
    const meta = automatic.operations.filter(m => m.operation === op);
    assert.equal(meta.length, Number(named.size > 0), "pending operation metadata for " + op);
    if (meta.length) {
      assert.equal(meta[0].local, kind === "local", "local request kind for " + op);
      assert.equal(meta[0].maxPending ?? 1, g.vertices.reduce(
        (peak, v) => Math.max(peak, occurrences(v.pending, op)), 0), "wrong peak occupancy for " + op);
    }
    if (kind !== "local") {
      assert.ok(g.replies.includes(op + "::TimedOut"), "no timeout reply for " + op);
      // A read could use this name for an ordinary adapter answer. The
      // archive cannot disambiguate that rare case. Fail closed.
      assert.equal(g.replies.includes(op + "::UncertainCrash"), kind === "write", "ambiguous request kind for " + op);
    }
    const steps = path(g, witness, op);
    const cycle = witness.cycleStart;
    if (maxSends === null) {
      assert.equal(remaining, null);
      assert.ok(natural(cycle) && cycle < steps.length - 1, "invalid cycle start for " + op);
      assert.equal(steps[cycle].at, steps.at(-1).at, "cycle returns to a different snapshot for " + op);
      assert.ok(steps[cycle].count < steps.at(-1).count, "cycle has no new issue for " + op);
    } else finite(g, row, steps);
    checkLoss(g, row);
    return { operation: op, kind, maxSends, remaining, steps, cycle };
  });
  assert.ok(checked.reduce((n, c) => n + c.steps.length, 0) <= limits.witnessSteps, "too many witness steps");
  return checked;
}
