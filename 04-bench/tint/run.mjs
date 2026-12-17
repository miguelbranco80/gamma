import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { trace } from "./bench.mjs"
import { cases } from "./cases.mjs"

const [, , checkout, output] = process.argv
assert(checkout, "Pass the Gamma checkout, optionally followed by a new output directory")
const gamma = resolve(checkout, "compiler/bin/gamma")
const local = name => join(import.meta.dirname, name)
const read = name => readFileSync(local(name), "utf8")
const sha = text => createHash("sha256").update(text).digest("hex")

for (const list of ["design.sha256", "plan.sha256"]) {
  for (const line of read(list).trim().split("\n")) {
    const [hash, file] = line.split("  ")
    assert.equal(sha(read(file)), hash, file + " differs from the registered version")
  }
}

const source = read("tint.gamma")
const edits = JSON.parse(read("edits.json"))
const programs = new Map([["baseline", source]])
for (const { id, from, to, expected, witness } of edits) {
  assert.match(id, /^[0-9a-f]{12}$/)
  assert(!programs.has(id))
  assert.equal(source.split(from).length, 2, id + " must replace just one span")
  assert.notEqual(from, to)
  assert.equal(expected, witness ? "different" : "same")
  if (witness) assert(Object.hasOwn(cases, witness))
  programs.set(id, source.replace(from, () => to))
}
assert.equal(new Set(programs.values()).size, programs.size)

const scratch = mkdtempSync(join(tmpdir(), "tint-"))
const records = []
const histories = {}
const capture = (id, program, actual, expected, witness) => {
  const stops = {}
  for (const [name, observations] of Object.entries(actual)) {
    const steps = cases[name]
    const index = observations.findIndex((o, i) => !isDeepStrictEqual(o, steps[i].want))
    if (index < 0) {
      assert.equal(observations.length, steps.length, name)
    } else {
      assert.equal(observations.length, index + 1)
      stops[name] = [index + 1, observations[index]]
    }
  }
  const result = Object.keys(stops).length ? "different" : "same"
  assert.equal(result, expected, id + " " + JSON.stringify(stops))
  if (witness) assert(Object.hasOwn(stops, witness), id + " missing " + witness)
  records.push({ id, source: sha(program), trace: sha(JSON.stringify(actual)), result, stops })
  histories[id] = actual
}

try {
  for (const [id, program] of programs) {
    const file = join(scratch, id + ".gamma")
    const binding = join(scratch, id + ".ts")
    writeFileSync(file, program)
    execFileSync(gamma, ["build", file, binding, "--local"], { stdio: "pipe" })
    const api = await import(pathToFileURL(binding))
    const actual = {}
    for (const [name, steps] of Object.entries(cases)) {
      actual[name] = await trace(api, join(scratch, id + "-" + name + ".sqlite"), steps)
    }
    const edit = edits.find(e => e.id === id)
    capture(id, program, actual, edit?.expected ?? "same", edit?.witness)
    if (id === "baseline") {
      for (const [fault, name] of [["swapped", "counter"], ["zero", "zero"]]) {
        const seen = await trace(api, join(scratch, fault + ".sqlite"), cases[name], fault)
        capture("host-" + fault, program, { [name]: seen }, "different", name)
      }
    }
  }

  const ledger = records.map(record => JSON.stringify(record) + "\n").join("")
  if (existsSync(local("readings.jsonl"))) {
    assert.equal(ledger, read("readings.jsonl"), "Observations changed")
  } else {
    assert(output, "Missing observations. Specify an empty destination for the initial run.")
  }
  if (output) {
    mkdirSync(output)
    const packet = join(output, "blind")
    mkdirSync(packet)
    writeFileSync(join(packet, "BRIEF.md"), read("BRIEF.md"))
    for (const [id, program] of programs) writeFileSync(join(packet, id + ".gamma"), program)
    writeFileSync(join(output, "readings.jsonl"), ledger)
    writeFileSync(join(output, "traces.json"), JSON.stringify(histories) + "\n")
  }
  console.log(programs.size + " programs, " + Object.keys(cases).length +
    " scenarios per program, two host controls. Observations SHA-256 " + sha(ledger))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
