// Compare two independently explored graphs of the same program. Every
// state with extra observations must still offer all the original choices.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { controlArchive } from "./evidence.mjs";
import { policies } from "./policies.mjs";

// A change to the observations, state representation or split actions
// requires review. In particular, never erase everything that differs.
const projection = {
  PayoutFlow: { keep: ["Approve", "Cancel"], erase: ["recent", "sent_4_Bank_bank_payout"] },
  Payout: { keep: ["Cancel"], erase: ["slot_viewResult"] },
  PayoutV2: { keep: ["Cancel"], erase: ["slot_viewResult"] },
  Publish: { keep: ["Cancel"], erase: ["slot_viewResult"], split: "Step_Committing_Catalog_publish__Decided" },
  Indexer: { keep: [], erase: ["recent"] },
};

function fields(text) {
  const values = new Map();
  for (const part of text.split(/\n(?=\/\\ )/)) {
    const m = part.match(/^\/\\ (\w+) = (.+)$/s);
    assert(m && !values.has(m[1]), "Expected one value per field");
    values.set(m[1], m[2].trim());
  }
  const seen = values.get("seen");
  assert(seen?.startsWith("{") && seen.endsWith("}"));
  const events = JSON.parse("[" + seen.slice(1, -1) + "]");
  assert(events.every(e => typeof e === "string"));
  values.set("seen", events.sort());
  return values;
}

function load(root, name, owner) {
  const file = part => readFileSync(join(root, (owner ? "policy-" : "") + name, part), "utf8");
  const report = JSON.parse(file("report.json"));
  const dot = file("Control.dot");
  assert.equal(report.status, "bounded");
  assert.equal(report.policy, owner ? policies[name].file : null);
  assert(controlArchive(report, dot, file("tlc.log")), "Incomplete control archive for " + name);
  const tla = file(name + ".tla");
  assert.match(file(name + ".cfg"), /^SPECIFICATION Spec$/m);
  assert(tla.split(/\r?\n/).includes("Spec == Init /\\ [][Next]_vars /\\ Fairness"));
  const vars = tla.match(/^vars == <<([\w, ]+)>>$/m)[1].split(", ").sort();
  const fairness = tla.split(/^Fairness ==\r?\n/m)[1].split(/^Spec ==/m)[0].trim().split(/\r?\n/);
  const clauses = fairness.map(row => row.trim().match(/^\/\\ WF_vars\((.+)\)$/)[1]);
  assert.deepEqual(clauses, report.weakFairness);
  assert.equal(new Set(vars).size, vars.length);
  const fair = clauses.map(c => c.split(" \\/ "));
  assert(fair.flat().every(label => /^\w+$/.test(label)));
  const nodes = new Map();
  const initial = new Set();
  for (const [, id, label, start] of dot.matchAll(/^(-?\d+) \[label=("(?:[^"\\]|\\.)*")(,style = filled|,tooltip=.*)?\];?$/gm)) {
    const state = fields(JSON.parse(label));
    assert.deepEqual([...state.keys()].sort(), vars);
    assert(!nodes.has(id));
    nodes.set(id, { state, next: [] });
    if (start === ",style = filled") initial.add(id);
  }
  assert.equal(initial.size, report.inputCoverage.initialStates ?? 1);
  assert.equal(nodes.size, report.distinctStates);
  let edges = 0;
  for (const [, from, to, action] of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)) {
    assert(nodes.has(from) && nodes.has(to));
    nodes.get(from).next.push({ action, to });
    edges++;
  }
  assert.equal(edges, report.inputCoverage.edges);
  const reached = new Set(initial);
  for (const id of reached) for (const { to } of nodes.get(id).next) reached.add(to);
  assert.equal(reached.size, nodes.size, "Unreachable control states");
  return { file: report.file, vars, fair, nodes, initial, edges };
}

function compare(name, plain, owner) {
  const { keep, erase, split } = projection[name];
  assert.equal(plain.file, owner.file);
  assert.deepEqual(owner.vars, [...plain.vars, ...erase].sort());
  // Label alternatives belong to one weak fairness obligation. Requiring
  // both alternatives to occur separately would strengthen the assumption.
  const labels = action => action === split ? [action + "_0", action + "_1"] : [action];
  assert.deepEqual(owner.fair, plain.fair.map(group => group.flatMap(labels)), "Different fair actions");
  const fair = new Set(owner.fair.flat());
  const key = state => JSON.stringify(plain.vars.map(field => field === "seen"
    ? state.get(field).filter(event => keep.includes(event)) : state.get(field)));
  const ids = new Map();
  for (const [id, { state }] of plain.nodes) {
    assert(state.get("seen").every(event => keep.includes(event)), "New history in the original model");
    ids.set(key(state), id);
  }
  assert.equal(ids.size, plain.nodes.size);
  const mapsTo = new Map();
  for (const [id, { state }] of owner.nodes) {
    const target = ids.get(key(state));
    assert(target, name + " policy introduced state " + key(state));
    mapsTo.set(id, target);
  }
  assert.deepEqual(new Set([...owner.initial].map(id => mapsTo.get(id))), plain.initial, "Different initial states");
  assert.equal(new Set(mapsTo.values()).size, plain.nodes.size, "Lost original states");
  for (const [id, node] of owner.nodes) {
    const base = mapsTo.get(id);
    const original = plain.nodes.get(base);
    const expected = original.next.flatMap(({ action, to }) => labels(action).map(l => l + " -> " + to));
    const actual = node.next.map(({ action, to }) => {
      const projected = mapsTo.get(to);
      assert(projected);
      if (fair.has(action)) {
        assert.equal(to === id, projected === base, "Policy changes whether a fair step stutters");
      }
      return action + " -> " + projected;
    });
    assert.deepEqual(actual.sort(), expected.sort(), name + " changed choices at " + id + " projecting to " + base);
  }
  return { program: name, states: plain.nodes.size, edges: plain.edges, observedStates: owner.nodes.size,
    observedEdges: owner.edges, fairnessGroups: owner.fair.length };
}

export function comparePolicies(root) {
  assert.deepEqual(Object.keys(projection).sort(), Object.keys(policies).sort());
  return Object.keys(projection).map(name => {
    const plain = load(root, name, false), owner = load(root, name, true);
    const result = compare(name, plain, owner);
    controls(name, plain, owner);
    return result;
  });
}

function controls(name, plain, owner) {
  const reject = (change, message) => {
    const edited = structuredClone(owner);
    change(edited);
    assert.throws(() => compare(name, plain, edited), message);
  };
  reject(g => g.initial.clear(), /Different initial states/);
  if (name === "PayoutFlow") {
    // This exact loss also passes a fresh TLC search with all states
    // reachable. Other histories retain Expired at this projected state.
    reject(g => {
      const candidates = [...g.nodes.values()].filter(({ state: s }) =>
        s.get("state") === '"Paying"' && s.get("num_attempts") === "2" && s.get("past_safe_until") === "TRUE" &&
        s.get("seen").includes("Bank.bank_payout::TimedOut") &&
        s.get("recent").includes('"Bank.bank_lookup::NotFound since Bank.bank_payout::TimedOut"'));
      assert.equal(candidates.length, 1);
      const node = candidates[0];
      node.next = node.next.filter(e => e.action !== "Step_Paying_Bank_bank_payout__Expired");
    }, /changed choices/);
    reject(g => {
      const node = [...g.nodes.values()].find(n => n.next.some(e => e.action === "Step_WaitingApproval_Cancel"));
      const a = node.next.find(e => e.action === "Step_WaitingApproval_Cancel");
      const b = node.next.find(e => e.action === "Step_WaitingApproval_ApprovalExpired");
      [a.to, b.to] = [b.to, a.to];
    }, /changed choices/);
  }
  if (name === "Publish") {
    reject(g => {
      const action = projection.Publish.split + "_0";
      const node = [...g.nodes.values()].find(n => n.next.some(e => e.action === action));
      node.next.find(e => e.action === action).action = projection.Publish.split + "_1";
    }, /changed choices/);
    reject(g => {
      const i = g.fair.findIndex(row => row.includes(projection.Publish.split + "_0"));
      g.fair.splice(i, 1, ...g.fair[i].map(x => [x]));
    }, /Different fair actions/);
  }
}
