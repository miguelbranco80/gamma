import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { edits } from "./edits.mjs"
import { exercise } from "./oracle.mjs"

const here = import.meta.dirname
const gamma = resolve(here, "../../../compiler/bin/gamma")
const baseline = readFileSync(join(here, "pocket-copy.gamma"), "utf8")
const sha = text => createHash("sha256").update(text).digest("hex")
const versions = [{ source: baseline, intent: "original" }, ...edits(baseline)]
  .map(version => ({ ...version, sha256: sha(version.source) }))
assert.equal(new Set(versions.map(v => v.sha256)).size, versions.length)
const [flag, dest] = process.argv.slice(2)
if (flag && !(flag === "--freeze" && dest)) throw Error("Usage: node trial.mjs [--freeze new-directory]")

const tmp = mkdtempSync(join(here, ".trial-"))
try {
  for (const { source, intent, sha256, witness, policy } of versions) {
    const dir = join(tmp, sha256)
    mkdirSync(dir)
    const src = join(dir, "program.gamma")
    const mod = join(dir, "generated.ts")
    writeFileSync(src, source)
    execFileSync(gamma, ["check", src])
    execFileSync(gamma, ["build", src, mod])

    const original = await exercise(mod, dir, { sweep: ["original", "refactor"].includes(intent) })
    const summarize = items => items.map(({ name, what }) => [name, what])
    const controls = [["wrong-source", "actions"], ["wrong-file", "view"]]
    assert.deepEqual(summarize(original.controls), controls)
    if (witness) {
      const [name, what, matches = () => true] = witness
      assert.ok(original.failures.some(f => f.name === name && f.what === what && matches(f.actual)),
        JSON.stringify({ sha256, witness, failures: original.failures }, null, 2))
    } else assert.deepEqual(original.failures, [])

    if (policy) {
      const changed = join(dir, "policy")
      mkdirSync(changed)
      const revised = await exercise(mod, changed, { policy })
      assert.deepEqual(summarize(revised.controls), controls)
      assert.deepEqual(revised.failures, [])
    }
    console.log(sha256.slice(0, 12), intent, original.cases, "cases", original.checks, "checks",
      "baseline differences", [...new Set(original.failures.map(x => x.name))].join(", ") || "none")
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

if (flag === "--freeze") {
  const candidates = versions.slice(1).sort((a, b) => a.sha256.localeCompare(b.sha256))
  const answers = JSON.stringify({
    original: sha(baseline),
    candidates: candidates.map(({ sha256, intent, reason, example }) => ({ sha256, intent, reason, example }))
  }, null, 2) + "\n"
  mkdirSync(dest)
  const blind = join(dest, "blind")
  mkdirSync(blind)
  writeFileSync(join(blind, "original.gamma"), baseline)
  for (const { source, sha256 } of candidates) writeFileSync(join(blind, sha256 + ".gamma"), source)
  writeFileSync(join(dest, "answers.json"), answers)
  writeFileSync(join(dest, "answers.sha256"), sha(answers) + "  answers.json\n")
  console.log(sha(answers))
}
