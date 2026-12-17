import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { edits, seed } from "./edits.mjs"
import { expectations, runs } from "./scenarios.mjs"

const read = name => readFileSync(join(import.meta.dirname, name), "utf8")
const hash = data => createHash("sha256").update(data).digest("hex")
const sources = ["BRIEF.md", "cleanup.gamma", "adapters.mjs", "edits.mjs", "scenarios.mjs", "experiment.mjs"]
const inputs = Object.fromEntries(sources.map(name => [name, hash(read(name))]))
const original = { "cleanup.gamma": read("cleanup.gamma"), "adapters.mjs": read("adapters.mjs") }
const order = ([name]) => hash(seed + "\n" + name)
assert.equal(new Set(edits.map(order)).size, edits.length)
const shuffled = edits.toSorted((a, b) => order(a) < order(b) ? -1 : 1)
const variants = [{ id: "baseline", files: original, edit: null }]
for (const [i, [name, from, to, file = "cleanup.gamma"]] of shuffled.entries()) {
  assert.equal(original[file].split(from).length, 2, name)
  const files = { ...original, [file]: original[file].replace(from, to) }
  variants.push({ id: "h" + String(i + 1).padStart(2, "0"), files, edit: { name, file, from, to } })
}

async function execute({ createCleanup, cleanupViews, adapters }, run, dir, index) {
  const id = run.name
  const persistent = run.steps.some(([action]) => action === "restart")
  const path = suffix => persistent ? join(dir, index + "-" + suffix + ".sqlite") : ":memory:"
  const inbox = new DatabaseSync(path("phone"))
  inbox.exec("CREATE TABLE messages (recipient TEXT, site TEXT, date TEXT, teams INTEGER)")
  const saved = inbox.prepare('SELECT recipient AS "to", site, date, teams FROM messages ORDER BY rowid')
  const calls = []
  const externals = adapters({ count: run.count, reply: run.reply }, inbox, calls)
  const open = () => createCleanup({ db: path("plans"), externals })
  let client = open()
  const args = index % 2
    ? { site: "Île Sud", date: "2027-04-03", captain: "+12025550113" }
    : { site: "Old Mill", date: "2027-04-10", captain: "+12025550172" }
  const plan = [...expectations(run, args)]
  const trace = []
  try {
    for (const { action, expected } of plan) {
      let error = null
      try {
        switch (action) {
          case "start": client.create(id, args); break
          case "path": case "field": client.choose(id, { narrow: action === "path" }); break
          case "cancel": client.cancel(id); break
          case "restart": await client.close(); client = open(); break
          case "settle":
            for (let i = 0; i < 3 && client.get(id).wake.kind === "RunnableNow"; i++) await client.runner.pump(id)
            break
          case "desk": case "phone": case "reject": case "lose": case "recover":
            await client.runner.pump(id)
            break
          default: throw new Error("Unexpected action " + action)
        }
      } catch (e) {
        if (action === "reject" && e.name === "RefinementError") error = e.name
        else if (action === "lose" && e.message === "reply lost") error = e.message
        else throw e
      }
      const board = cleanupViews.v1(client.get(id).state)
      const texts = saved.all().map(row => ({ ...row }))
      trace.push({ id, action, expected, actual: { board, calls: [...calls], texts, error } })
    }
  } finally {
    await client.close()
    inbox.close()
  }
  return trace
}

async function score(files, dir) {
  mkdirSync(dir)
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  execFileSync("gamma", ["check", "cleanup.gamma"], { cwd: dir })
  execFileSync("gamma", ["build", "cleanup.gamma", "generated.ts", "--local"], { cwd: dir })
  const load = name => import(pathToFileURL(join(dir, name)).href)
  const app = { ...await load("generated.ts"), ...await load("adapters.mjs") }
  const trace = []
  for (const [index, run] of runs.entries()) trace.push(...await execute(app, run, dir, index))
  const failures = new Set()
  const first = {}
  for (const { id, action, expected, actual } of trace) {
    for (const key of Object.keys(expected)) {
      if (!isDeepStrictEqual(expected[key], actual[key])) {
        failures.add(id)
        first[key] ??= { scenario: id, action, expected: expected[key], actual: actual[key] }
      }
    }
  }
  const digest = side => hash(JSON.stringify(trace.map(row => [row.id, row.action, row[side]])))
  const verdict = failures.size ? "different" : "same on scenarios"
  return { checks: trace.length, oracle: digest("expected"), observed: digest("actual"), verdict, failedScenarios: failures.size, first }
}

const [mode, destination] = process.argv.slice(2)
assert.ok(!mode || mode === "--export" || mode === "--record")
const frozen = mode === "--record" ? null : JSON.parse(read("manifest.json"))
if (frozen) assert.deepEqual(inputs, frozen.inputs)
if (mode === "--export") {
  mkdirSync(destination)
  for (const { id, files } of variants) {
    assert.equal(hash(files["cleanup.gamma"]), frozen.cases[id].gamma)
    writeFileSync(join(destination, id + ".gamma"), files["cleanup.gamma"], { flag: "wx" })
  }
} else {
  const temp = mkdtempSync(join(import.meta.dirname, ".run-"))
  try {
    const result = { seed, inputs, scenarios: runs.length, cases: {} }
    for (const { id, files, edit } of variants) {
      const { checks, oracle, ...outcome } = await score(files, join(temp, id))
      assert.equal(outcome.observed === oracle, outcome.failedScenarios === 0)
      result.observations ??= checks
      result.oracle ??= oracle
      assert.equal(checks, result.observations)
      assert.equal(oracle, result.oracle)
      const gamma = hash(files["cleanup.gamma"])
      const adapter = hash(files["adapters.mjs"])
      result.cases[id] = { edit, gamma, adapter, ...outcome }
      if (id === "baseline") assert.deepEqual(outcome.first, {})
    }
    const json = JSON.stringify(result, null, 2) + "\n"
    if (mode === "--record") process.stdout.write(json)
    else {
      assert.equal(json, read("manifest.json"))
      console.log("Reproduced", variants.length, "cases,", runs.length, "scenarios each.", hash(json))
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
