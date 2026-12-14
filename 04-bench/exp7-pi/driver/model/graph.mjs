// Read the specific TLC -dump dot,actionlabels layout used in this experiment.
// Quoted numeric fingerprints are kept as strings (they exceed Number precision).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const key = JSON.stringify;
function parse(label) {
  const raw = Object.fromEntries(JSON.parse(label).split("\n").map(line => {
    const parts = line.match(/^\/\\ (\w+) = (.*)$/);
    assert.ok(parts, line);
    return [parts[1], parts[2]];
  }));
  const names = s => {
    if (s === '"NONE"') return [];
    const list = JSON.parse("[" + s.replace(/^\{|\}$/g, "") + "]");
    assert.ok(list.every(x => typeof x === "string"));
    return list.sort();
  };
  function flag(field) {
    assert.ok(["TRUE", "FALSE"].includes(raw[field]));
    return raw[field] === "TRUE";
  }
  const shape = {
    state: JSON.parse(raw.state), work: names(raw.outbox), live: names(raw.live),
    lost: names(raw.lost), expired: names(raw.expired), due: flag("due"),
  };
  return { shape, event: JSON.parse(raw.lastEvent), online: flag("online"), scan: flag("scan"),
    armed: flag("armed"), edges: [] };
}

export function graph(file, count) {
  const nodes = new Map(), edges = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!/^-?\d/.test(line)) continue;
    const edge = line.match(/^(-?\d+) -> (-?\d+) \[label="(\w+)/);
    if (edge) { edges.push(edge.slice(1)); continue; }
    if (line.includes('[style="dashed"]')) continue;
    const node = line.match(/^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/);
    assert.ok(node, line);
    assert.ok(!nodes.has(node[1]));
    nodes.set(node[1], parse(node[2]));
  }
  assert.equal(nodes.size, count);
  for (const [from, to, label] of edges) {
    assert.ok(nodes.has(from) && nodes.has(to));
    nodes.get(from).edges.push({ label, target: nodes.get(to) });
  }
  return nodes;
}

// Project away the implementation of the event loop. Require the *same*
// sweep for every ready-to-scan representative of a projected snapshot.
function sweep(node, events = [], depth = 0) {
  assert.ok(depth < 10 && node.online && node.scan);
  const choices = node.edges.filter(e => ["Park", "Claim", "Fire", "Recover"].includes(e.label));
  assert.ok(choices.length);
  const results = choices.map(({ label, target: to }) => {
    const kind = label === "Park" ? to.armed ? "DueAt" : "Blocked" : "RunnableNow";
    let sends = [], after = to.shape, steps = events;
    if (label === "Claim") sends = to.shape.live.filter(op => !node.shape.live.includes(op));
    if (label === "Recover" || label === "Fire") {
      // Requeuing a read changes host state without a Gamma event.
      const stepped = label === "Fire" || node.shape.state !== to.shape.state;
      const tail = sweep(to, stepped ? [...events, to.event] : events, depth + 1);
      ({ sends, after, events: steps } = tail);
    }
    return { kind, label, sends, after, events: steps };
  });
  // Different orders of requeueing two lost reads must be observationally equal.
  for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
  return results[0];
}

export function forecasts(nodes) {
  const cases = new Map();
  for (const node of nodes.values()) {
    if (!node.online) continue;
    const before = node.shape, id = key(before);
    if (!cases.has(id)) cases.set(id, { before, deliveries: {} });
    const scenario = cases.get(id);
    if (node.scan) {
      const expected = sweep(node);
      if (scenario.expected) assert.deepEqual(scenario.expected, expected);
      scenario.expected = expected;
    }
    for (const { label, target } of node.edges) {
      if (!["Input", "Reply", "Reject"].includes(label)) continue;
      let event = target.event;
      if (label === "Reject") {
        const op = before.live.find(x => !target.shape.live.includes(x));
        assert.ok(op);
        event = "reject " + op;
      }
      if (scenario.deliveries[event]) assert.deepEqual(scenario.deliveries[event], target.shape);
      scenario.deliveries[event] = target.shape;
    }
  }
  for (const s of cases.values()) assert.ok(s.expected, "no scan state for " + key(s.before));
  return [...cases.values()];
}
