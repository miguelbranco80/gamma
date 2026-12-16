import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const here = import.meta.dirname
export const gamma = resolve(here, "../../../compiler/bin/gamma")
const original = readFileSync(join(here, "app.gamma"), "utf8")
const digest = source => createHash("sha256").update(source).digest("hex")
const baseline = digest(original)

// Each edit applies once to the original. A named schedule must witness the stated outcome.
export const cases = [{ kind: "base", id: baseline, source: original, test: "-", delta: "owner examples" }]
function edit(kind, test, delta, before, after) {
  assert.equal(original.split(before).length, 2, before)
  const source = original.replace(before, after)
  cases.push({ kind, test, delta, id: digest(source), source })
}

edit("error", "day", "explicit cut shown during daytime",
  "!daytime || cut.clean", "daytime || cut.clean")
edit("error", "edge", "seven-second fade rejected",
  "cut.seconds <= room + 7", "cut.seconds < room + 7")
edit("error", "tie", "later tied cut wins",
  "cost(next, window) < cost(old, window)", "cost(next, window) <= cost(old, window)")
edit("error", "trim", "recipient gets untrimmed duration",
  "let seconds = if trim { room } else { cut.seconds }", "let seconds = cut.seconds")
edit("error", "skip", "producer cannot skip the break",
  "on Skip => { enter Skipped }", "ignore Skip")
edit("error", "restart", "recovery searches by track and misses the slot",
  "Playout.lookup(station, slot, timeout: 2s)", "Playout.lookup(station, expected.track, timeout: 2s)")
edit("error", "rival", "credits a different cue with the same track",
  "if actual == expected", "if actual.track == expected.track")
edit("error", "cutoff", "issues a write at airtime",
  "safe_until: air_time)", "safe_until: air_time + 1s)")

function refactor(note, before, after) { edit("refactor", "-", note, before, after) }
refactor("express the prohibited combination",
  "!daytime || cut.clean", "!(daytime && !cut.clean)")
refactor("bound the minimum directly, room is at least ten",
  "cut.seconds + 3 >= room", "cut.seconds >= room - 3")
refactor("name the incumbent score",
  "if cost(next, window) < cost(old, window)",
  "let incumbent = cost(old, window)\n            if cost(next, window) < incumbent")
refactor("handle mismatched receipt first",
  "if receipt == expected { enter Scheduled(expected) }\n      else { enter Investigate }",
  "if receipt != expected { enter Investigate }\n      else { enter Scheduled(expected) }")
refactor("split inconclusive answers",
  "on Playout.lookup::{Missing | TimedOut} => { enter Investigate }",
  "on Playout.lookup::Missing => { enter Investigate }\n    on Playout.lookup::TimedOut => { enter Investigate }")

edit("policy", "overnight", "require clean cuts even at night",
  "let acceptable = !daytime || cut.clean", "let acceptable = cut.clean")
edit("policy", "short", "allow four seconds of silence",
  "cut.seconds + 3 >= room", "cut.seconds + 4 >= room")
edit("policy", "weight", "prefer three seconds of silence to one faded second",
  "(cut.seconds - room) * 2", "(cut.seconds - room) * 4")
assert.equal(new Set(cases.map(c => c.id)).size, 17)

export function compile(entry, tmp) {
  const file = join(tmp, entry.id + ".gamma")
  const target = join(tmp, entry.id + ".ts")
  writeFileSync(file, entry.source)
  execFileSync(gamma, ["check", file])
  execFileSync(gamma, ["build", file, target, "--local"])
  return target
}

if (import.meta.main) {
  const tmp = mkdtempSync(join(here, ".build-"))
  try {
    for (const entry of cases) compile(entry, tmp)
  } finally { rmSync(tmp, { recursive: true }) }

  const out = resolve(process.argv[2] ?? join(here, "sealed"))
  mkdirSync(out, { recursive: true })
  const files = new Map(cases.map(({ id, source }) => [id + ".gamma", source]))
  files.set("baseline.txt", baseline + "\n")
  for (const path of readdirSync(out)) {
    assert.ok(files.has(path) && readFileSync(join(out, path), "utf8") === files.get(path), "use an empty directory")
  }
  for (const name of [...files.keys()].sort()) writeFileSync(join(out, name), files.get(name))
  const rows = cases.map(c => [c.id, c.kind, c.test, c.delta].join("\t"))
  assert.equal(readFileSync(join(here, "mapping.tsv"), "utf8"), ["sha256\tkind\tschedule\texpectation", ...rows, ""].join("\n"))
  console.log("Checked and built all 17 sources.")
}
