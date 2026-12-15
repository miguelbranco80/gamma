// Translation check for the finite product. Use the original sampled frames
// and owner data, never parse the generated Next relation or its predicates.
// The sampled client, one-request recipient abstraction and TLC's textual
// observations are shared assumptions. This is not a proof of the sampler.
import { requireThat, same } from "./load.mjs";

function initial(example) {
  return { example, pc: 1, rows: [], posted: false, delayed: 0, last: "Init" };
}

// Read the observable variables in both the DOT export and a failing trace.
// Keep TLC's 64-bit fingerprints as strings. They are local to one search.
function parse(text) {
  const fields = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const match = /^\/\\ (\w+) = (.*)$/.exec(line);
    if (!match) continue;
    requireThat(!Object.hasOwn(fields, match[1]), "Duplicate outcome variable " + match[1]);
    fields[match[1]] = match[2];
  }
  const { example, pc, rows, posted, delayed, last } = fields;
  requireThat(Object.keys(fields).length === 6 && [example, pc, delayed].every(v => /^\d+$/.test(v)) &&
    /^(TRUE|FALSE)$/.test(posted) && /^<<(?:\d+(?:, *\d+)*)?>>$/.test(rows) && /^"\w+"$/.test(last),
    "Incomplete or unrecognized outcome state");
  return { example: Number(example), pc: Number(pc), rows: JSON.parse("[" + rows.slice(2, -2) + "]"),
    posted: posted === "TRUE", delayed: Number(delayed), last: JSON.parse(last) };
}

function decisions(rule, { values, tables }) {
  requireThat(rule.examples.length === tables.length, "Outcome graph has the wrong number of clients");
  const clients = tables.map(table => table.map(node => {
    const body = values.findIndex(v => same(v, node.value)) + 1;
    requireThat(body > 0, "Missing outcome value at " + node.at);
    return { ...node, body };
  }));
  const frame = ({ example, pc }) => {
    const f = clients[example - 1]?.[pc - 1];
    requireThat(f, "Unknown outcome frame " + example + "/" + pc);
    return f;
  };

  function successors(s) {
    if (s.last === "Init") return [{ ...s, last: "Start" }];
    const choices = [];
    const offer = (last, updates) => choices.push({ ...s, ...updates, last });
    const commit = pc => rule.recipient === "idempotent" && s.rows.length ? s.rows :
      [...s.rows, frame({ example: s.example, pc }).body];
    if (s.delayed) offer("ArriveLate", { rows: commit(s.delayed), delayed: 0 });
    const f = frame(s);
    switch (f.kind) {
      case "write":
        if (s.posted) offer("Acknowledge", { pc: f.success, posted: false });
        else offer("Commit", { rows: commit(s.pc), posted: true });
        for (const [loss, pc] of [["WriteTimeout", f.timeout], ["UncertainCrash", f.crash]]) {
          offer(loss, { pc, posted: false });
          if (!s.posted && !s.delayed) offer(loss, { pc, posted: false, delayed: s.pc });
        }
        break;
      case "read":
        offer("LookupTimeout", { pc: f.timeout });
        if (s.rows.length) offer("Found", { pc: f.success });
        else if (f.missing) offer("Missing", { pc: f.missing });
        break;
      case "wait":
        f.inputs.forEach(({ to }, i) => offer("Input" + (i + 1), { pc: to }));
        break;
      case "stop": break; // a late delivery remains possible
      default: throw Error("Unknown client decision at " + f.at);
    }
    return choices;
  }

  function violations(s) {
    const bad = [];
    const plan = rule.examples[s.example - 1];
    const { kind, value } = frame(s);
    if (s.last === "Init") return bad;
    if (kind === "write" && !same(value, plan.write.request)) bad.push("AuthorizedWrite");
    if (kind === "read" && !same(value, plan.lookup.request)) bad.push("AuthorizedLookup");
    if (s.rows.length > 1) bad.push("AtMostOnce");
    const match = s.rows.every(id => same(values[id - 1], plan.write.request));
    if (!match) bad.push("AuthorizedCommit");
    if (kind === "stop" || kind === "wait") {
      if (same(value, plan.confirmed)) {
        if (kind === "wait") bad.push("DeclaredResult");
        else if (s.rows.length !== 1 || !match) bad.push("HonestConfirmation");
      } else if (!plan.unresolved.some(v => same(value, v))) bad.push("DeclaredResult");
    }
    return bad;
  }
  return { successors, violations };
}

export function validateTrace(log, violation, rule, frames) {
  const { successors, violations } = decisions(rule, frames);
  const path = log.split(/^State \d+: /m).slice(1).map(parse);
  requireThat(path.length > 1 && same(path[0], initial(path[0].example)), "Missing outcome trace start");
  for (const [i, state] of path.entries()) {
    if (i > 0) requireThat(successors(path[i - 1]).some(next => same(state, next)),
      "Cannot reproduce outcome trace step " + state.last);
    const bad = violations(state);
    requireThat(i === path.length - 1 ? bad.includes(violation) : !bad.length,
      "Outcome trace does not establish " + violation + " at the reported step");
  }
  return path.slice(1);
}

const key = JSON.stringify;
export function validateGraph(dot, states, rule, frames) {
  const { successors, violations } = decisions(rule, frames);
  const nodes = new Map(), byId = new Map(), initialIds = new Set(), edges = [];
  for (const line of dot.split(/\r?\n/)) {
    if (!/^-?\d/.test(line)) continue;
    const edge = /^(-?\d+) -> (-?\d+) \[label="/.exec(line);
    if (edge) { edges.push(edge.slice(1)); continue; }
    const record = /^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/.exec(line);
    requireThat(record && !byId.has(record[1]), "Malformed outcome graph node");
    const state = parse(JSON.parse(record[2]));
    const k = key(state);
    requireThat(!nodes.has(k), "Duplicate outcome graph state");
    nodes.set(k, { state, targets: new Set() });
    byId.set(record[1], k);
    if (line.includes("style = filled")) initialIds.add(k);
  }
  requireThat(nodes.size === states, "Outcome graph state count disagrees with TLC");
  for (const [from, to] of edges) {
    requireThat(byId.has(from) && byId.has(to), "Outcome graph has a dangling transition");
    nodes.get(byId.get(from)).targets.add(byId.get(to));
  }

  const reachable = new Set(rule.examples.map((_, i) => key(initial(i + 1))));
  requireThat(same(initialIds, reachable), "Outcome graph has different initial orders");
  let transitions = 0, inputs = 0, lateAfterMissing = 0;
  // A set iterator includes the states appended to it during traversal.
  for (const k of reachable) {
    const { state, targets } = nodes.get(k);
    const bad = violations(state);
    requireThat(!bad.length, "Independent check contradicts TLC at " + k + " on " + bad.join(", "));
    const expected = new Set();
    for (const next of successors(state)) {
      const dest = key(next);
      requireThat(targets.has(dest), "Outcome graph omits " + state.last + " -> " + next.last + " from " + k);
      expected.add(dest);
      reachable.add(dest);
      if (next.last.startsWith("Input")) inputs++;
      if (state.last === "Missing" && next.last === "ArriveLate") lateAfterMissing++;
    }
    requireThat(expected.size === targets.size, "Unexpected outcome transition from " + k);
    transitions += expected.size;
  }
  requireThat(nodes.size === reachable.size, "Outcome graph contains unreachable states");
  return { initial: initialIds.size, states, transitions, inputs, lateAfterMissing };
}
