// Observe the generated client at the album boundary and at the owner's screen.
// No calls to generated planning helpers or matching on private state tags.
import { spawnSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

const id = "phone:72"
const request = "export-84"
const photo = "été/雪.raw"
const file = "offline/93"
const args = { request, photo, compact: true }
const image = { width: 4032, height: 3024, sideways: true, transparent: true }
const recipe = { source: photo, width: 480, height: 640, format: "png" }
const inspected = ["inspect", { photo }]
const saved = (recipe) => ["save", { request, recipe }]
const found = ["find", { request }]
const ready = (recipe) => ({ tag: "Ready", value: { file, recipe } })

// Stored size, swap, transparency, compact, expected upright size and format.
const sizes = [
  [4032, 3024, true,  true,  true,   480,  640, "png"],
  [ 101,   73, false, false, false,  101,   73, "jpeg"],
  [ 101,   73, true,  false, true,    73,  101, "jpeg"],
  [2400, 1800, false, false, false, 1600, 1200, "jpeg"],
  [1800, 2400, false, true,  false, 1200, 1600, "png"],
  [1600, 1600, true,  false, false, 1600, 1600, "jpeg"],
  [1601, 1600, false, false, false, 1600, 1599, "jpeg"],
  [1280,    3, false, false, true,   640,    1, "jpeg"],
  [3200,   19, true,  true,  true,     3,  640, "png"],
  [3200,   21, false, true,  true,   640,    4, "png"],
  [ 256,  256, false, false, true,   256,  256, "jpeg"],
  [ 257,  100, false, false, true,   257,  100, "jpeg"],
  [ 641,  640, false, false, true,   640,  639, "jpeg"],
  [ 640,  480, false, true,  true,   640,  480, "png"],
  [   1,    1, false, false, true,     1,    1, "jpeg"],
  [100000,  1, true,  false, false,    1, 1600, "jpeg"],
  [1,  100000, false, true,  true,     1,  640, "png"],
]

// Exit inside the adapter, after the recipient has recorded the save. Let a
// different process discover the lost answer from the actual SQLite outbox.
if (process.argv[2] === "--interrupt") {
  const [, , , modulePath, db, ledger] = process.argv
  const { createPocketCopy } = await import(modulePath)
  const record = (...entry) => appendFileSync(ledger, JSON.stringify(entry) + "\n")
  const Album = {
    async inspect(input) { record("inspect", input); return { tag: "Image", value: image } },
    async save(input) { record("save", input); process.exit(73) }
  }
  const c = createPocketCopy({ db, externals: { Album }, nowMs: () => 1000 })
  c.create(id, args)
  await c.runner.pump(id)
  await c.runner.pump(id)
  throw Error("Did not reach the save adapter")
}

export async function exercise(modulePath, directory, { policy = {}, sweep = false } = {}) {
  const { createPocketCopy, pocketCopyViews } = await import(modulePath)
  const failures = []
  const controls = []
  let cases = 0
  let checks = 0

  async function run(name, options = {}) {
    cases++
    const { row = sizes[0], read = "Image", save = "Saved", lookups = [],
      cancel, invalid = false, interrupt = false, reopen = false, advance = false, fault } = options
    const [width, height, sideways, transparent, compact, w, h, format] = row
    const expected = { source: photo, width: w, height: h, format }
    const observed = []
    const wanted = []
    let now = 200_000
    let lookup = 0
    let c
    const db = interrupt || reopen ? join(directory, name + ".sqlite") : ":memory:"
    const check = (what, actual, expected) => {
      checks++
      if (!isDeepStrictEqual(actual, expected)) {
        const item = { name, what, actual, expected }
        if (fault) controls.push(item)
        else failures.push(item)
      }
    }
    const Album = {
      async inspect(input) {
        observed.push(["inspect", input])
        return read === "Image" ? { tag: read, value: { width, height, sideways, transparent } } : { tag: read }
      },
      async save(input) {
        const sent = fault === "outgoing" ? { ...input, recipe: { ...input.recipe, source: request } } : input
        observed.push(["save", sent])
        if (cancel === "sent") c.cancel(id)
        if (interrupt) return { tag: "Rejected" } // a second write is observable
        return save === "Saved" ? { tag: save, value: fault === "incoming" ? request : file } : { tag: save }
      },
      async find(input) {
        observed.push(["find", input])
        const tag = lookups[lookup++] ?? "TimedOut"
        if (interrupt && input.request !== observed[1][1].request) return { tag: "Missing" }
        return tag === "Found" ? { tag, value: file } : { tag }
      }
    }
    const open = () => createPocketCopy({ db, externals: { Album }, nowMs: () => now })
    function view(label) {
      const current = c.get(id)
      check("view", pocketCopyViews.v1(current.state), typeof label === "string" ? { tag: label } : label)
      const idle = label === "Unconfirmed" && policy.poll ? "DueAt" : "Blocked"
      check("work", current.wake.kind, ["Preparing", "Saving", "Checking"].includes(label) ? "RunnableNow" : idle)
      const active = c.store.listActiveInstanceIds("PocketCopy").includes(id)
      check("active", active, ["Preparing", "Saving", "Checking", "Unconfirmed"].includes(label))
    }
    async function pump() { return await c.runner.pump(id) }
    try {
      if (interrupt) {
        const ledger = join(directory, "recipient.jsonl")
        const child = spawnSync(process.execPath, [import.meta.filename, "--interrupt", modulePath, db, ledger],
          { encoding: "utf8", timeout: 10_000 })
        if (child.status !== 73) throw Error(child.stderr || "Worker did not exit after saving")
        observed.push(...readFileSync(ledger, "utf8").trim().split("\n").map(row => JSON.parse(row)))
        wanted.push(inspected, saved(recipe), found)
        c = open()
        view("Saving")
        const recovered = await pump()
        check("recovered", recovered.abandonedRecovered, 1)
        view(ready(recipe))
        return
      }
      c = open()
      c.create(id, { ...args, compact })
      view("Preparing")
      c.checkAgain(id)
      if (cancel === "reading") {
        c.cancel(id)
        await pump()
        view("Cancelled")
        return
      }
      wanted.push(inspected)
      if (invalid) {
        let caught
        try { await pump() } catch (err) { caught = err.name }
        check("invalid input", caught, "RefinementError")
        check("rollback", pocketCopyViews.v1(c.get(id).state), { tag: "Preparing" })
        return
      }
      await pump()
      if (read !== "Image") { view("Unavailable"); return }
      view("Saving")
      if (cancel === "queued") c.cancel(id)
      c.checkAgain(id)
      wanted.push(saved(expected))
      await pump()
      if (save === "Saved") { view(ready(expected)); return }
      if (save === "Rejected") { view("Failed"); return }
      for (const [index, tag] of lookups.entries()) {
        view("Checking")
        c.checkAgain(id)
        c.cancel(id)
        wanted.push(found)
        await pump()
        if (tag === "Found") { view(ready(expected)); return }
        if (tag === "Rejected") { view("Failed"); return }
        view("Unconfirmed")
        if (reopen) {
          await c.close()
          c = open()
          view("Unconfirmed")
        }
        if (cancel === "waiting") {
          c.cancel(id)
          view(policy.stop ? "StoppedWatching" : "Unconfirmed")
          return
        }
        if (advance) {
          now += 59_999
          await pump()
          view("Unconfirmed")
          now++
          await pump()
          if (policy.poll) {
            wanted.push(found)
            view(ready(expected))
          } else view("Unconfirmed")
          return
        }
        if (index + 1 < lookups.length) c.checkAgain(id)
      }
    } catch (error) {
      check("exception", error.message, null)
    } finally {
      check("actions", observed, wanted)
      await c?.close()
    }
  }

  for (const row of sizes) {
    const name = row.slice(0, 2).join("x") + (row[4] ? "-compact" : "-standard")
    const output = policy.sizes?.[name]
    await run(name, { row: output ? [...row.slice(0, 5), ...output] : row })
  }
  // Exercise the original and proposed refactors on the same boundary grid.
  // Calculate endpoints independently with exact integer ratios.
  if (sweep) {
    const edges = [1, 2, 639, 640, 641, 1599, 1600, 1601, 100000]
    for (const x of edges) for (const y of edges) for (let mask = 0; mask < 8; mask++) {
      const [swap, alpha, compact] = [1, 2, 4].map(bit => !!(mask & bit))
      const limit = compact ? 640n : 1600n
      const denominator = [BigInt(x), BigInt(y), limit].reduce((a, b) => a > b ? a : b)
      const output = n => Number(BigInt(n) * limit / denominator) || 1
      const [w, h] = (swap ? [y, x] : [x, y]).map(output)
      await run(`grid-${x}-${y}-${mask}`, { row: [x, y, swap, alpha, compact, w, h, alpha ? "png" : "jpeg"] })
    }
  }
  for (const width of [0, 1.5, 100001]) await run("invalid-" + width, { row: [width, ...sizes[0].slice(1)], invalid: true })
  for (const cancel of ["reading", "queued", "sent"]) await run("cancel-" + cancel, { cancel })
  await run("cancel-waiting", { save: "TimedOut", lookups: ["Missing"], cancel: "waiting" })
  await run("unavailable", { read: "Missing" })
  await run("unresponsive", { read: "TimedOut" })
  await run("rejected", { save: "Rejected" })
  await run("lookup", { save: "TimedOut", lookups: ["Found"] })
  await run("negative", { save: "TimedOut", lookups: ["Rejected"] })
  await run("late", { save: "TimedOut", lookups: ["Missing", "TimedOut", "Missing", "Found"], reopen: true })
  await run("unresolved", { save: "TimedOut", lookups: ["TimedOut"] })
  await run("quiet-minute", { save: "TimedOut", lookups: ["Missing", "Found"], advance: true })
  await run("eventual-rejection", { save: "UncertainCrash", lookups: ["Missing", "Rejected"] })
  await run("restart", { interrupt: true, lookups: ["Found"] })
  await run("wrong-source", { fault: "outgoing" })
  await run("wrong-file", { fault: "incoming" })
  return { cases, checks, failures, controls }
}
