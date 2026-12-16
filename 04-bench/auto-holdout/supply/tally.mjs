// Count identified cases separately from differences and accepted edits.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { checkFreeze } from "./produce.mjs"

checkFreeze()
const json = name => JSON.parse(readFileSync(join(import.meta.dirname, name)))
const cases = json("frozen.json").cases
const readers = json(process.argv[3] ?? "readers.json")
const scores = json(process.argv[2] ?? "first.json")
assert.equal(scores.length, cases.length)
for (const sheet of Object.values(readers)) {
  assert.equal(new Set(sheet.map(x => x[0])).size, cases.length)
  assert.equal(sheet.length, cases.length)
}
const groups = {}
for (const { id, sha256, kind } of cases) {
  const code = createHash("sha256").update("supply|" + sha256).digest("hex").slice(0,7)
  const row = scores.find(x => x.id === id)
  assert.equal(row.digest, sha256)
  assert.equal(Object.hasOwn(row, "pair"), kind !== "base")
  const group = groups[kind] ??= {}
  const count = (axis, value) => {
    assert(value)
    const stats = group[axis] ??= {}
    stats[value] = (stats[value] ?? 0) + 1
  }
  for (const axis of ["single","recover","pair"]) if (axis !== "pair" || kind !== "base") count(axis, row[axis])
  for (const [reader, sheet] of Object.entries(readers)) {
    const [, label, reason] = sheet.find(x => x[0] === code)
    assert(["inspect","question","open"].includes(label) && reason.trim())
    count(reader,label)
  }
}
console.log(JSON.stringify(groups,null,2))
