// Compare the whole visible tuple on a *committed* TLC vertex. An
// intermediate replay state cannot be read by a caller of this transaction.
import assert from "node:assert/strict";
import { wireKey } from "./load.mjs";

const keys = object => Object.keys(object).sort();
const atomic = value => typeof value === "string" || typeof value === "boolean";

// The TLA+ module lists paths and states. Text returned to a caller belongs
// in JSON, never interpolated into the module. Cases use the actual result
// slot in TLC. A missing arm means no prediction for that field and state.
export function answers(input, tags, terminal, vars, quotedSet) {
  const { views, viewSlot } = input.report.projection;
  const names = keys(views);
  const markers = new Map();
  for (const row of input.tla.split("\n").filter(s => s.startsWith("\\* Public path "))) {
    const m = /^\\\* Public path (\w+(?:\.\w+)?(?:\.tag)?) in (.+)$/.exec(row);
    assert.ok(m && !markers.has(m[1]), "invalid public path marker");
    markers.set(m[1], quotedSet(m[2]).sort());
  }
  assert.deepEqual([...markers.keys()].sort(), names, "public paths in the module");
  const cases = new Map(), open = [];
  const byTag = new Map(tags.map(tag => [tag, []]));
  for (const path of names) {
    const row = views[path];
    assert.deepEqual(keys(row), markers.get(path), "projected states for " + path);
    const states = tags.filter(tag => !Object.hasOwn(row, tag));
    if (states.length) open.push({ path, states });
    for (const [tag, answer] of Object.entries(row)) {
      assert.ok(byTag.has(tag), "unknown state in public view");
      if (!atomic(answer)) {
        assert.ok(terminal.includes(tag) && answer && !Array.isArray(answer) && keys(answer).length &&
          Object.values(answer).every(atomic), "invalid result cases for " + path);
        if (cases.has(tag)) assert.deepEqual(cases.get(tag), keys(answer), "result constructors for " + path);
        cases.set(tag, keys(answer));
      }
      byTag.get(tag).push([path, answer]);
    }
  }
  const slot = cases.size ? "slot_" + viewSlot : undefined;
  if (slot) {
    assert.ok(/^viewResult_*$/.test(viewSlot) && vars.includes(slot), "missing public result slot");
    const rows = input.tla.split("\n").filter(s => s.startsWith("Slot_" + viewSlot + "_Values == "));
    assert.equal(rows.length, 1, "expected a single result domain");
    const variants = [...new Set(["NONE", ...[...cases.values()].flat()])].sort();
    assert.deepEqual(quotedSet(rows[0].split(" == ")[1]).sort(), variants, "public result domain");
  } else assert.equal(viewSlot, null, "unexpected public result slot");
  function project(tag, fields) {
    const variant = slot && JSON.parse(fields.get(slot));
    if (cases.has(tag)) assert.ok(cases.get(tag).includes(variant), "wrong result constructor in " + tag);
    else if (slot) assert.equal(variant, "NONE", "unexpected active result in " + tag);
    const visible = Object.fromEntries(byTag.get(tag).map(([path, answer]) =>
      [path, atomic(answer) ? answer : answer[variant]]));
    return { visible, variant };
  }
  return { slot, project, names, open, cases };
}

// Keep one shared set of matching vertices across fields. Choosing a
// separate constructor per field would admit combinations no run returns.
export function publicStep(graph, candidates, result, stats) {
  let vertices = candidates;
  const { tag, value } = result.frame.state;
  const predicted = graph.vertices[vertices[0]].visible;
  let checks = 0;
  for (const path of Object.keys(predicted)) {
    const [version, ...fields] = path.split(".");
    const actual = fields.reduce((v, k) => v?.[wireKey(k)], result.observation.views[version]);
    const matched = vertices.filter(i => graph.vertices[i].visible[path] === actual);
    if (!matched.length) return { miss: {
      check: "view", reason: "No matching public answer", state: tag,
      field: "views." + path, actual: actual === undefined ? { absent: true } : actual,
      possible: [...new Set(vertices.map(i => graph.vertices[i].visible[path]))],
    } };
    vertices = matched;
    checks++;
  }
  if (graph.answers.cases.has(tag)) {
    const matched = vertices.filter(i => graph.vertices[i].variant === value?.tag);
    if (!matched.length) return { miss: {
      check: "view", reason: "No matching result constructor", state: tag,
      field: "result.tag", actual: value?.tag ?? { absent: true },
      possible: [...new Set(vertices.map(i => graph.vertices[i].variant))],
    } };
    vertices = matched;
  }
  if (checks) {
    stats.publicAnswers ??= { snapshots: 0, values: 0 };
    stats.publicAnswers.snapshots++;
    stats.publicAnswers.values += checks;
  }
  return { vertices };
}

export function publicCoverage(graph, visited, views) {
  const { names, open } = graph.answers;
  assert.deepEqual([...new Set(names.map(path => path.split(".")[0]))].sort(), keys(views), "public view versions");
  if (!names.length) return;
  const possible = new Map(), matched = new Set();
  for (const [i, v] of graph.vertices.entries()) {
    if (v.replay) continue;
    for (const [path, value] of Object.entries(v.visible)) {
      const key = JSON.stringify([v.tag, path, value]);
      possible.set(key, { state: v.tag, path, value });
      if (visited.has(i)) matched.add(key);
    }
  }
  const modeledOnly = [...possible.keys()].filter(k => !matched.has(k)).sort().map(k => possible.get(k));
  return { paths: names, open, matched: matched.size, modeledOnly };
}
