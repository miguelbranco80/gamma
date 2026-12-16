// The least upper bucket represents cap and all larger values. A second
// marker stands for unknown. It lets execution continue without a comparison.
import assert from "node:assert/strict";
import { wireKey } from "./load.mjs";

export function counters({ report, tla }, vars) {
  const fields = Object.entries(report.projection.savedNumbers);
  assert.deepEqual(fields.map(([field]) => "num_" + field).sort(),
    vars.filter(v => v.startsWith("num_")).sort(), "saved counter fields");
  const markers = [...tla.matchAll(/^Unknown_(\w+) == (\d+)$/gm)].map(m => [m[1], Number(m[2])]);
  const cells = fields.map(([field, data]) => {
    const cap = data.saturatesAt;
    assert.ok(Number.isSafeInteger(cap) && cap > 0 && cap < Number.MAX_SAFE_INTEGER, "invalid saturation point");
    assert.ok(tla.includes("\n  /\\ num_" + field + " \\in 0..Unknown_" + field + "\n"),
      "missing saved counter range");
    return { field, key: wireKey(field), cap };
  });
  assert.deepEqual(markers, cells.map(c => [c.field, c.cap + 1]), "saved counter markers");
  function project(values) {
    return cells.map(({ field, cap }) => {
      const raw = values.get("num_" + field);
      const n = Number(raw);
      assert.ok(/^(0|[1-9]\d*)$/.test(raw) && n <= cap + 1, "invalid saved counter value");
      return n === cap + 1 ? null : n;
    });
  }
  return { cells, project };
}

// Match each decision, including replays before commit. Keep the same
// candidate vertices for *all* fields. Unknown is counted only when the
// executable has a numeric value, avoiding a count at inactive states.
export function counterStep(g, candidates, taken, payload, stats) {
  let vertices = candidates;
  for (const [i, { field, key, cap }] of g.counters.entries()) {
    const actual = payload && Object.hasOwn(payload, key) ? payload[key] : undefined;
    const number = Number.isSafeInteger(actual);
    const predicted = v => g.vertices[v].numbers[i];
    const matched = vertices.filter(v => {
      const n = predicted(v);
      return n === null || (number && n === Math.min(actual, cap));
    });
    if (!matched.length) {
      const possible = [...new Set(vertices.map(predicted))].map(v => v === cap ? { atLeast: cap } : v);
      return { miss: {
        check: "counter", reason: "No matching saved counter", field: "saved." + field,
        actual: actual === undefined ? { absent: true } : actual, possible,
        event: taken.event, replay: taken.replay, state: taken.state,
      } };
    }
    vertices = matched;
    if (number) {
      const facts = stats.savedCounters ??= { exact: 0, saturated: 0, unknown: 0 };
      if (matched.some(v => predicted(v) === null)) facts.unknown++;
      else if (actual >= cap) facts.saturated++;
      else facts.exact++;
    }
  }
  return { vertices };
}
