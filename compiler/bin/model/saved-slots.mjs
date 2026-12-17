// Active state markers distinguish whole enum payloads from inline fields,
// including an inline field named payload. Presence means Some vs None,
// without any assertion about the identity of the handle inside Some.
import assert from "node:assert/strict";
import { wireKey } from "./load.mjs";

// A Gamma constructor cannot contain a dot. NONE can be a real tag.
const unknown = ".unknown";

export function slots(tla, vars, tags, viewSlot, quotedSet) {
  const names = vars.filter(x => /^(lin|slot)_/.test(x) && x !== viewSlot).sort();
  const active = new Map(tags.map(t => [t, []]));
  const markers = new Set();
  let payload;
  const lines = tla.split("\n");
  for (const line of lines.filter(s => s.startsWith("\\* Saved slot "))) {
    const m = /^\\\* Saved slot ((lin|slot)_(\w+)) in (\{.+\})( as payload)?$/.exec(line);
    assert.ok(m && !markers.has(m[1]), "invalid saved slot marker");
    const [, column, prefix, field, domain, suffix] = m;
    const whole = !!suffix;
    if (whole) {
      assert.ok(!payload && prefix === "slot", "invalid saved payload marker");
      payload = column;
    }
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
      assert.equal(variants.has(unknown), whole, "saved payload domain");
    }
    for (const owner of owners) {
      const fields = active.get(owner), key = wireKey(field);
      assert.ok(!fields.some(f => whole || f.whole || f.key === key), "ambiguous saved field in " + owner);
      fields.push({ column, field, key, optional, variants, whole });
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
  // Check the write against every stored edge, including paths the sampler
  // misses. Replacing a known constructor with unknown would hide a mismatch.
  function checkWrite(before, after, step) {
    if (!payload) return;
    const write = step.payloadWrite;
    const expected = write === undefined ? before.slots[payload] ?? "NONE"
      : write.startsWith('"') ? JSON.parse(write) : before.slots[write];
    assert.equal(after.slots[payload] ?? "NONE", expected, "saved payload at " + step.label);
  }
  return { active, project, payload, checkWrite };
}

export function slotStep(g, vertices, taken, payload, stats) {
  for (const { column, field, key, optional, whole, variants } of g.slots.get(taken.state)) {
    const actual = whole ? payload?.tag : payload?.[key]?.tag;
    const predicted = i => g.vertices[i].slots[column];
    const matched = vertices.filter(i => predicted(i) === actual ||
      (whole && predicted(i) === unknown && variants.has(actual)));
    if (!matched.length) return { miss: {
      check: "slot", reason: optional ? "No matching handle presence" : "No matching saved constructor",
      field: whole ? "saved" : "saved." + field, actual: actual ?? { absent: true }, possible: [...new Set(vertices.map(predicted))],
      state: taken.state, event: taken.event, replay: taken.replay,
    } };
    vertices = matched;
    // A surviving opaque path is compatible, but supplies no evidence.
    if (whole && matched.some(i => predicted(i) === unknown)) continue;
    const counts = stats.savedSlots ??= { presence: 0, constructors: 0 };
    if (optional) counts.presence++;
    else counts.constructors++;
  }
  return { vertices };
}
