// Score the *cases* singled out. Diagnoses still require a separate reading.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cases } from "./radio/prepare.mjs";

const read = path => readFileSync(path, "utf8");
const key = new Map();
function register(digest, fault) {
  const code = createHash("sha256").update("inspection|" + digest).digest("hex").slice(0, 7);
  assert(!key.has(code));
  key.set(code, fault);
}
for (const x of JSON.parse(read(join(import.meta.dirname, "field/first.json")))) register(x.digest, x.kind === "fault");
for (const x of cases) register(x.id, x.kind === "error");
assert.equal(key.size, 49);
assert.equal([...key.values()].filter(Boolean).length, 26);

const files = process.argv.slice(2);
const readings = files.length ? files : [join(import.meta.dirname, "brief-readers.json")];
for (const path of readings) {
  const sheets = JSON.parse(read(path));
  for (const [reader, rows] of Object.entries(sheets)) {
    const counts = () => ({ inspect: 0, question: 0, open: 0 });
    const result = { fault: counts(), other: counts() };
    const unseen = new Set(key.keys());
    for (const [code, label, reason] of rows) {
      assert(unseen.delete(code), "duplicate or unknown code " + code);
      const group = key.get(code) ? result.fault : result.other;
      assert(Object.hasOwn(group, label));
      assert(reason.trim());
      group[label]++;
    }
    assert.equal(unseen.size, 0);
    console.log(reader, JSON.stringify(result));
  }
}
