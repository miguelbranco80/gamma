import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { alternatives } from "./edits.mjs"
import { schedules } from "./schedules.mjs"

const home = import.meta.dirname
const read = name => readFileSync(join(home, name), "utf8")
const hash = body => createHash("sha256").update(body).digest("hex")
const original = read("app.gamma")

function make({ edits = [], ...label }) {
  let source = original
  for (const [before, after] of edits) {
    assert.equal(source.split(before).length, 2, "ambiguous or missing edit in " + label.title)
    source = source.replace(before, () => after)
  }
  const sha256 = hash(source)
  return { id: sha256.slice(0, 12), sha256, ...label, source }
}

export const base = make({ kind: "base", title: "Original" })
export const candidates = [base, ...alternatives.map(make)]
assert.equal(new Set(candidates.map(c => c.id)).size, candidates.length)
assert.equal(new Set(schedules.map(s => s.name)).size, schedules.length)

const files = ["app.gamma", "edits.mjs", "schedules.mjs", "sqlite.mjs", "produce.mjs", "score.mjs"]
const manifest = {
  format: 1,
  files: Object.fromEntries(files.map(name => [name, hash(read(name))])),
  schedules: schedules.map(s => ({ name: s.name, sha256: hash(JSON.stringify(s)) })),
  cases: candidates.map(({ source, ...label }) => label)
}

export function freeze() {
  writeFileSync(join(home, "frozen.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" })
}

export function checkFreeze() {
  assert.deepEqual(JSON.parse(read("frozen.json")), manifest, "inputs or labels differ from frozen.json")
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv.length !== 3) throw new Error("usage: node produce.mjs OUTPUT_DIRECTORY")
  checkFreeze()
  const output = resolve(process.argv[2])
  const sealed = join(output, "sealed")
  mkdirSync(output, { recursive: true })
  mkdirSync(sealed)
  writeFileSync(join(output, "base.gamma"), base.source, { flag: "wx" })
  for (const candidate of candidates.slice(1).sort((a, b) => a.id.localeCompare(b.id))) {
    const path = join(sealed, candidate.id)
    mkdirSync(path)
    writeFileSync(join(path, "app.gamma"), candidate.source, { flag: "wx" })
  }
}
