import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { cases } from "./cases.mjs"
import { play } from "./play.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const gamma = resolve(here, "../../compiler/bin/gamma")
const read = name => readFileSync(join(here, name), "utf8")
const sha = text => createHash("sha256").update(text).digest("hex")
const save = (dir, name, data) => writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + "\n")
const original = { "crossing.gamma": read("crossing.gamma"), "host.mjs": read("host.mjs") }
const edits = JSON.parse(read("edits.json"))
const ids = ["base", ...Object.keys(edits).sort()]

function writeInput(dir, id) {
  mkdirSync(dir)
  const files = { ...original }
  if (id !== "base") {
    const [file, before, after] = edits[id]
    assert.match(id, /^r[a-f0-9]{8}$/)
    assert(Object.hasOwn(files, file) && before !== after && !/[\r\n]/.test(before + after))
    assert.equal(files[file].split(before).length, 2, "each edit must match exactly once")
    files[file] = files[file].replace(before, () => after)
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return { gamma: sha(files["crossing.gamma"]), host: sha(files["host.mjs"]) }
}

async function measure(root) {
  const sources = {}
  for (const file of ["BRIEF.md", ...Object.keys(original), "cases.mjs", "play.mjs", "run.mjs", "edits.json"]) {
    sources[file] = sha(read(file))
  }
  const results = {}, traces = {}
  for (const id of ids) {
    const dir = join(root, id)
    const hashes = writeInput(dir, id)
    const app = join(dir, "crossing.gamma")
    execFileSync(gamma, ["check", app])
    execFileSync(gamma, ["build", app, join(dir, "generated.ts"), "--local"])
    const observations = {}, departures = []
    let witness
    for (const [name, steps, calls] of cases) {
      assert(!Object.hasOwn(observations, name))
      const db = join(dir, String(Object.keys(observations).length))
      mkdirSync(db)
      const inputs = steps.map(([at, action]) => [at, action])
      const actual = await play(db, inputs)
      const expected = { views: ["waiting", ...steps.map(step => step[2])], calls }
      if (!isDeepStrictEqual(actual, expected)) {
        departures.push(name)
        const at = actual.views.findIndex((display, i) => display !== expected.views[i])
        witness ??= at >= 0
          ? { name, step: at, expected: expected.views[at], actual: actual.views[at] }
          : { name, expectedCalls: calls, actualCalls: actual.calls }
      }
      observations[name] = actual
    }
    if (id === "base") assert.deepStrictEqual(departures, [], "baseline differs from the brief")
    traces[id] = observations
    results[id] = { ...hashes, observed: sha(JSON.stringify(observations)), departures, witness: witness ?? null }
  }
  return { manifest: { sources, schedules: cases.length, results }, traces }
}

const [command = "test", out] = process.argv.slice(2)
if (command === "export" && out) {
  mkdirSync(out)
  for (const id of ids) writeInput(join(out, id), id)
} else if ((command === "test" && !out) || (command === "capture" && out)) {
  if (out) mkdirSync(out)
  const temp = mkdtempSync(join(tmpdir(), "crossing-"))
  try {
    const { manifest, traces } = await measure(temp)
    if (out) {
      save(out, "frozen.json", manifest)
      save(out, "observations.json", traces)
    } else {
      assert.deepStrictEqual(manifest, JSON.parse(read("frozen.json")), "frozen evidence changed")
    }
    const changed = Object.values(manifest.results).filter(r => r.departures.length).length
    console.log(ids.length + " builds × " + cases.length + " schedules. " + changed +
      " revisions depart from the brief, " + (ids.length - 1 - changed) + " agree on these schedules.")
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
} else {
  throw Error("Use test, capture NEW_DIRECTORY or export NEW_DIRECTORY")
}
