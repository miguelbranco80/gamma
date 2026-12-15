import assert from "node:assert/strict";
import { controlArchive } from "../../scripts/evidence.mjs";

// Interpret only the shape of the ordinary PayoutFlow export. No owner
// policy, sent variable or attempts field is an input to the path count.
const payment = "Bank.bank_payout";
export function graph({ dot, tla, report, log }) {
  assert.equal(report.file, "04-bench/exp2-payout/payout.gamma");
  assert.equal(report.status, "bounded");
  assert.equal(report.policy, null);
  assert.ok(controlArchive(report, dot, log), "incomplete control graph");
  const nodes = new Map(), arcs = [], initial = [];
  for (const line of dot.split(/\r?\n/)) {
    const row = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"(.*)\]$/.exec(line.replace(/;$/, ""));
    if (row) {
      const [, fingerprint, label, style] = row;
      assert.ok(!nodes.has(fingerprint));
      const fields = label.replaceAll('\\"', '"').split("\\n");
      const boxes = fields.filter(f => f.startsWith("/\\\\ outbox = "));
      assert.equal(boxes.length, 1);
      const box = boxes[0].slice("/\\\\ outbox = ".length);
      assert.match(box, /^\{(?:"[\w.]+")?(?:, "[\w.]+")*\}$/);
      const node = { id: nodes.size, fingerprint, pending: box.includes('"' + payment + '"') };
      if (/style\s*=\s*filled/.test(style)) initial.push(node);
      nodes.set(fingerprint, node);
    } else if (line.includes(" -> ")) {
      const edge = /^(-?\d+) -> (-?\d+) \[label="(\w+)"/.exec(line);
      if (!edge) {
        assert.match(line, /^(-?\d+) -> \1 \[style="?dashed/);
        continue;
      }
      arcs.push(edge.slice(1));
    }
  }
  assert.equal(initial.length, 1);
  assert.equal(initial[0].pending, false);
  assert.equal(nodes.size, report.distinctStates);
  assert.equal(arcs.length, report.inputCoverage.edges);
  const actions = new Map();
  for (const block of tla.split(/\r?\n\r?\n/)) {
    const name = /^(\w+) ==\r?\n/m.exec(block)?.[1];
    if (name) {
      assert.ok(!actions.has(name));
      actions.set(name, block);
    }
  }
  const edges = arcs.map(([src, dst, action]) => {
    const from = nodes.get(src), to = nodes.get(dst);
    assert.ok(from && to && actions.has(action), "unrecognized edge " + action);
    const body = actions.get(action);
    const assignments = [...body.matchAll(/\boutbox' = (.*)$/gm)].map(m => m[1]);
    const leavesBox = /UNCHANGED (?:<<[^>]*\boutbox\b|outbox\b|vars\b)/.test(body);
    assert.equal(assignments.length + Number(leavesBox), 1, action);
    // A replacement while pending could hide a send in this projection.
    if (from.pending && to.pending) assert.ok(leavesBox, "ambiguous replacement " + action);
    if (leavesBox) assert.equal(from.pending, to.pending);
    if (assignments[0]?.includes(payment)) assert.equal(assignments[0], '{"Bank.bank_payout"}');
    assert.equal(!from.pending && to.pending, assignments[0] === '{"Bank.bank_payout"}', action);
    return { a: from.id, b: to.id, action };
  });
  return { start: initial[0].id, vertices: [...nodes.values()], edges };
}

// Propose an upper bound at each vertex and a path attaining the maximum.
// Retain distinct costs even where the graph merges different histories.
export function propose({ start, vertices, edges }) {
  const outgoing = vertices.map(() => []);
  for (const edge of edges) outgoing[edge.a].push(edge);
  const costs = vertices.map(() => new Set());
  const queue = [{ id: start, count: 0, path: [] }];
  let witness;
  for (const { id, count, path } of queue) {
    assert.ok(count <= 5, "sixth payment in control graph");
    if (costs[id].has(count)) continue;
    costs[id].add(count);
    if (count === 5) witness ??= path;
    for (const { b, action } of outgoing[id]) {
      const next = count + Number(!vertices[id].pending && vertices[b].pending);
      queue.push({ id: b, count: next, path: [...path, { action, id: b, count: next }] });
    }
  }
  assert.ok(costs.every(c => c.size), "disconnected vertex");
  assert.ok(witness, "fifth payment unreachable");
  return { rank: costs.map(c => Math.max(...c)), witness };
}

export function render(template, { start, vertices, edges }, { rank, witness }) {
  const table = (name, type, data, fallback) => [
    `def ${name} : Nat → ${type}`,
    ...data.flatMap((x, i) => x === fallback ? [] : [`  | ${i} => ${x}`]),
    `  | _ => ${fallback}`,
  ].join("\n");
  const defs = [
    `def start : Nat := ${start}`,
    "def edges : List Edge := [\n  " + edges.map(({ a, b }) => `(${a}, ${b})`).join(",\n  ") + "]",
    table("pending", "Bool", vertices.map(v => v.pending), false),
    table("rank", "Nat", rank, 0),
  ];
  const path = witness.map(({ id, count, action }, i) => {
    const prev = i ? witness[i - 1].id : start;
    const index = edges.findIndex(e => e.a === prev && e.b === id && e.action === action);
    assert.ok(index >= 0);
    return `have h${i + 1} : Walk ${id} ${count} := .step h${i} (selected ${index} rfl)`;
  });
  path.push(`exact ⟨_, h${witness.length}⟩`);
  return template.replace("/- GRAPH -/", defs.join("\n\n")).replace("/- PATH -/", path.join("\n  "));
}
