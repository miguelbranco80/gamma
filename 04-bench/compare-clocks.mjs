// Differential experiment on two directories produced by npm run verify.
// Require a matching successor for every action at *every* old state, in
// both directions. Projecting a union of edges could conceal a lost choice.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { controlArchive } from "../scripts/evidence.mjs";

const [before, after] = process.argv.slice(2);
assert(before && after, "Pass two verification archive directories, older first");
const clock = "ClockAdvancePastSafe";
const read = (dir, path) => readFileSync(join(dir, path), "utf8");

function checks(root) {
  const map = new Map();
  for (const file of readdirSync(root, { recursive: true }).sort()) {
    if (!file.endsWith("/Control.dot")) continue;
    const name = dirname(file);
    const dir = join(root, name);
    const report = JSON.parse(read(dir, "report.json"));
    if (report.status !== "bounded" || report.projection.cutoff !== null) continue;
    const dot = read(dir, "Control.dot");
    assert(controlArchive(report, dot, read(dir, "tlc.log")), name);
    map.set(name, { report, dot });
  }
  return map;
}

function graph({ report, dot }, old) {
  const states = new Map();
  let initial;
  for (const [, id, label, init] of dot.matchAll(/^(-?\d+) \[label="(.*?)"(,style = filled)?\];?$/gm)) {
    const fields = label.split("\\n");
    const time = fields.filter(s => s.includes(" past_safe_until = "));
    assert.equal(time.length, Number(old));
    const bit = time[0]?.split(" = ")[1];
    if (old) assert(["FALSE", "TRUE"].includes(bit));
    const key = JSON.stringify(fields.filter(s => !time.includes(s)).sort());
    assert(!states.has(id));
    states.set(id, { key, bit, next: [] });
    if (init) {
      assert.equal(initial, undefined);
      if (old) assert.equal(bit, "FALSE");
      initial = key;
    }
  }
  assert(initial);
  assert.equal(states.size, report.distinctStates);
  let edges = 0, erased = 0;
  for (const [, a, b, label] of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)) {
    const src = states.get(a), dst = states.get(b);
    assert(src && dst);
    edges++;
    if (label === clock) {
      assert(old && src.bit === "FALSE" && dst.bit === "TRUE" && src.key === dst.key);
      erased++;
    } else {
      assert.equal(src.bit, dst.bit);
      src.next.push(JSON.stringify([label, dst.key]));
    }
  }
  assert.equal(edges, report.inputCoverage.edges);
  const relation = new Map();
  for (const { key, next } of states.values()) {
    next.sort();
    if (relation.has(key)) {
      assert(old);
      assert.deepEqual(next, relation.get(key));
    }
    relation.set(key, next);
  }
  const fairness = report.weakFairness.filter(action => action !== clock);
  assert.equal(fairness.length + Number(old), report.weakFairness.length);
  const witnesses = report.witnesses.map(({ name, status }) => [name, status]);
  return { result: { initial, relation, fairness, witnesses, claims: report.claims }, states: states.size, edges, erased };
}

const left = checks(before), right = checks(after);
assert(left.size);
assert.deepEqual([...left.keys()], [...right.keys()]);
let oldStates = 0, newStates = 0, oldEdges = 0, newEdges = 0, removed = 0;
for (const [name, run] of left) {
  const a = graph(run, true), b = graph(right.get(name), false);
  assert.deepEqual(a.result, b.result, name);
  oldStates += a.states; newStates += b.states;
  oldEdges += a.edges; newEdges += b.edges; removed += a.erased;
  console.log(name, a.states, "→", b.states, "states", a.edges, "→", b.edges, "edges");
}
console.log({ checks: left.size, oldStates, newStates, oldEdges, newEdges, removed });
