import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual as same } from "node:util"
import { base, candidates, checkFreeze, freeze } from "./produce.mjs"
import { schedules } from "./schedules.mjs"
import { play } from "./sqlite.mjs"

const cli = resolve(import.meta.dirname, "../../../compiler/bin/gamma")

async function compile(candidate, dir) {
  const source = join(dir, "app.gamma")
  const client = join(dir, "client.ts")
  writeFileSync(source, candidate.source)
  execFileSync(cli, ["check", source])
  execFileSync(cli, ["build", source, client, "--local"])
  return import(pathToFileURL(client).href)
}

// A build failure, a runtime exception or a broken adapter aborts the run.
// Only an observable disagreement can count as a failing example.
async function run(program, test, dir, candidate, corruptStorage = false) {
  const actions = test.steps.map(s => s.action)
  const observations = play(program, structuredClone(test.input), actions, dir, corruptStorage)
  let difference
  let index = 0
  for await (const actual of observations) {
    const { action, expected, changes } = test.steps[index++]
    const required = changes[candidate.policy] ?? expected
    if (!difference && !same(actual, expected)) {
      difference = { name: test.name, step: index, action, expected, actual }
    }
    if (difference && (candidate.kind === "fault" || corruptStorage)) return difference
    assert.deepEqual(actual, required, candidate.id + " / " + test.name + " / step " + index)
  }
  assert.equal(index, actions.length)
  return difference
}

async function score(candidate, work) {
  const dir = join(work, candidate.id)
  mkdirSync(dir)
  const program = await compile(candidate, dir)
  const changes = []
  for (const [index, test] of schedules.entries()) {
    const path = join(dir, String(index))
    mkdirSync(path)
    const diff = await run(program, test, path, candidate)
    if (diff) changes.push(diff)
    if (candidate === base && test.name === "ordinary") {
      const control = await run(program, test, dir, candidate, true)
      assert.ok(control, "a wrong row escaped the recipient check")
      assert.deepEqual(control.actual.status, control.expected.status)
      assert.deepEqual(control.actual.calls, control.expected.calls)
      assert.notDeepEqual(control.actual.rows, control.expected.rows)
    }
  }
  const { id, kind, title } = candidate
  const witness = changes.find(change => change.name === candidate.witness)
  if (kind === "policy" || kind === "fault") {
    assert.ok(witness, id + " lacks its promised difference on " + candidate.witness)
  } else {
    assert.equal(changes.length, 0)
  }
  return { id, kind, title, changed: changes.map(d => d.name), witness }
}

async function main(mode) {
  if (mode !== "--freeze") checkFreeze()
  const ordinary = schedules.find(test => test.name === "ordinary")
  assert.ok(ordinary, "missing adapter control")
  const policies = candidates.filter(c => c.kind === "policy").map(c => c.policy)
  for (const test of schedules) {
    for (const step of test.steps) {
      for (const key of Object.keys(step.changes)) assert.ok(policies.includes(key), key)
    }
  }
  const work = mkdtempSync(join(tmpdir(), "gamma-supply-"))
  try {
    const results = []
    for (const candidate of candidates) {
      const result = await score(candidate, work)
      results.push(result)
      if (mode !== "--json") {
        const witness = result.witness
        const suffix = witness ? " — " + witness.name + ", step " + witness.step : ""
        console.log(result.id, result.kind.padEnd(8), result.title + suffix)
      }
    }
    if (mode === "--freeze") freeze()
    if (mode === "--json") {
      console.log(JSON.stringify({ schedules: schedules.length, adapterControl: true, results }, null, 2))
    } else {
      console.log("Checked", results.length, "programs across", schedules.length, "schedules. All witnesses and the adapter control reproduced.")
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv.length > 3 || ![undefined, "--json", "--freeze"].includes(process.argv[2])) {
  throw new Error("usage: node score.mjs [--json | --freeze]")
}
await main(process.argv[2])
