// Only inline state fields get these TLA+ variables. The same spelling
// can denote an unrelated field elsewhere. Presence means Some vs None,
// without any assertion about the identity of the handle inside Some.
import assert from "node:assert/strict";
import { wireKey } from "./load.mjs";

export function slots(tla, vars, tags, viewSlot, quotedSet) {
  const names = vars.filter(x => /^(lin|slot)_/.test(x) && x !== viewSlot).sort();
  const active = new Map(tags.map(t => [t, []]));
  const markers = new Set();
  const lines = tla.split("\n");
  for (const line of lines.filter(s => s.startsWith("\\* Saved slot "))) {
    const m = /^\\\* Saved slot ((lin|slot)_(\w+)) in (.+)$/.exec(line);
    assert.ok(m && !markers.has(m[1]), "invalid saved slot marker");
    const [, column, prefix, field, domain] = m;
    markers.add(column);
    const owners = quotedSet(domain);
    assert.ok(owners.length && owners.every(t => active.has(t)), "invalid saved slot states");
    const optional = prefix === "lin";
    let variants;
    if (!optional) {
      const declarations = lines.filter(s => s.startsWith("Slot_" + field + "_Values == "));
      assert.equal(declarations.length, 1, "expected a single saved enum domain");
      variants = new Set(quotedSet(declarations[0].split(" == ")[1]));
      assert.ok(variants.has("NONE"), "missing inactive enum value");
    }
    for (const owner of owners) {
      const fields = active.get(owner), key = wireKey(field);
      assert.ok(!fields.some(f => f.key === key), "ambiguous saved field in " + owner);
      fields.push({ column, field, key, optional, variants });
    }
  }
  assert.deepEqual([...markers].sort(), names, "saved slot variables");
  const project = (tag, values) => {
    const byTag = active.get(tag), projected = {};
    for (const column of names) {
      const raw = values.get(column);
      const cell = byTag.find(f => f.column === column);
      if (!cell) {
        assert.equal(raw, column.startsWith("lin_") ? "FALSE" : '"NONE"', "active slot outside its state");
      } else if (cell.optional) {
        assert.ok(raw === "TRUE" || raw === "FALSE", "invalid saved presence");
        projected[column] = raw === "TRUE" ? "Some" : "None";
      } else {
        const variant = JSON.parse(raw);
        assert.ok(cell.variants.has(variant), "unknown saved constructor");
        projected[column] = variant;
      }
    }
    return projected;
  };
  return { active, project };
}

export function slotStep(g, vertices, taken, payload, stats) {
  for (const { column, field, key, optional } of g.slots.get(taken.state)) {
    const actual = payload?.[key]?.tag;
    const predicted = i => g.vertices[i].slots[column];
    const matched = vertices.filter(i => predicted(i) === actual);
    if (!matched.length) return { miss: {
      check: "slot", reason: optional ? "No matching handle presence" : "No matching saved constructor",
      field: "saved." + field, actual: actual ?? { absent: true }, possible: [...new Set(vertices.map(predicted))],
      state: taken.state, event: taken.event, replay: taken.replay,
    } };
    vertices = matched;
    const counts = stats.savedSlots ??= { presence: 0, constructors: 0 };
    if (optional) counts.presence++;
    else counts.constructors++;
  }
  return { vertices };
}
