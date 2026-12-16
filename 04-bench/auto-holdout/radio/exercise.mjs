import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { cases, compile, here } from "./prepare.mjs"

const station = "Lake FM", slot = "2026-12-16T17:12:00Z"
const airTime = Date.parse(slot)
const cut = (track, seconds, extra = {}) => ({ track, seconds, canFade: true, clean: true, licence: station, ...extra })
const cue = (track, seconds, fade = false) => ({ station, slot, track, seconds, fade })
const panel = (prompt, track = "") => ({ prompt, track })
const opening = panel("Offer a track")
const manual = panel("Check the console")
const song = cut("Brass", 55)
const exact = cue("Brass", 55)
const rival = cue("Brass", 53)
const explicit = cut("Night mix", 55, { clean: false })
const trim = cut("Sunrise", 58)

// Literal editorial decisions. Each expected cue specifies the independently checked DB row.
function schedule(name, cuts, winner, options = {}) {
  const track = winner?.track
  const selected = winner ? panel("Ready to cue", track) : opening
  const frozen = winner ? panel("Sending", track) : opening
  const result = winner ? panel("Queued", track) : opening
  const expected = {
    selected, frozen, result, writes: winner ? 1 : 0, reads: [], rows: winner ? [winner] : [],
    ...options.expect,
  }
  return { name, cuts, ...options, expected }
}
const readback = [{ station, slot }]
const schedules = [
  schedule("day", [explicit], null),
  schedule("overnight", [explicit], cue("Night mix", 55), { daytime: false }),
  schedule("short", [cut("Tag", 51)], null),
  schedule("edge", [cut("Ferry", 62)], cue("Ferry", 55, true)),
  schedule("trim", [trim], cue("Sunrise", 55, true), { saved: "selection" }),
  schedule("tie", [cut("June", 53), cut("July", 56)], cue("June", 53)),
  schedule("weight", [cut("Old", 52), cut("New", 56)], cue("New", 55, true)),
  schedule("rights", [cut("Open", 52, { licence: "*" }), cut("Elsewhere", 55, { licence: "Bay AM" }),
    cut("Live", 56, { canFade: false }), cut("Over", 63)], cue("Open", 52)),
  schedule("minimum", [cut("Bells", 7)], cue("Bells", 7), { window: 15 }),
  schedule("maximum", [cut("Suite", 900), cut("Chorus", 302)], cue("Chorus", 295, true), { window: 300 }),
  schedule("skip", [song], exact, { skip: true, expect: {
    frozen: panel("Skipped"), result: panel("Skipped"), writes: 0, rows: [],
  } }),
  schedule("cutoff", [song], exact, { offset: 0, expect: { result: panel("Break closed"), writes: 0, rows: [] } }),
  schedule("last-ms", [song], exact, { offset: -1 }),
  schedule("busy", [song], exact, { existing: rival, expect: { result: panel("Slot in use"), rows: [rival] } }),
  schedule("wrong-receipt", [song], exact, { fault: "wrong", expect: { result: manual } }),
  schedule("restart", [song], exact, { fault: "crash", saved: "sent", expect: { reads: readback } }),
  schedule("timeout", [song], exact, { fault: "timeout", expect: { reads: readback } }),
  schedule("rival", [song], exact, { existing: rival, fault: "timeout", saved: "checking",
    expect: { result: manual, reads: readback, rows: [rival] } }),
  schedule("late", [song], exact, { fault: "late", expect: { result: manual, reads: readback } }),
  schedule("missing", [song], exact, { fault: "lost", expect: { result: manual, reads: readback, rows: [] } }),
  schedule("read-timeout", [song], exact, { fault: "silent", expect: { result: manual, reads: readback } }),
]

async function execute(base, release, s, mutateHost = false) {
  const dir = mkdtempSync(join(here, ".run-"))
  const db = join(dir, "worker.sqlite")
  const path = join(dir, "console.sqlite")
  const recipient = new DatabaseSync(path)
  recipient.exec(`CREATE TABLE playlist(station TEXT, slot TEXT, track TEXT, seconds INTEGER, fade INTEGER,
    PRIMARY KEY(station,slot)) STRICT`)
  const insert = recipient.prepare("INSERT INTO playlist VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING")
  const store = c => insert.run(c.station, c.slot, c.track, c.seconds, Number(c.fade)).changes
  const decode = row => row && { ...row, fade: Boolean(row.fade) }
  if (s.existing) store(s.existing)
  let writes = 0, late, clock = airTime - 10_000
  const reads = []
  const Playout = {
    async queue({ cue }) {
      writes++
      if (s.fault === "lost") return { tag: "TimedOut" }
      if (s.fault === "late") { late = cue; return { tag: "TimedOut" } }
      const stored = store(mutateHost ? { ...cue, seconds: cue.seconds + 1 } : cue)
      if (s.fault === "crash") throw Error("reply connection dropped")
      if (["timeout", "silent"].includes(s.fault)) return { tag: "TimedOut" }
      if (!stored) return { tag: "Busy" }
      return { tag: "Booked", value: s.fault === "wrong" ? { ...cue, station: "Hill FM" } : cue }
    },
    async lookup(key) {
      reads.push({ ...key })
      if (s.fault === "silent") return { tag: "TimedOut" }
      const row = recipient.prepare("SELECT * FROM playlist WHERE station=? AND slot=?").get(key.station, key.slot)
      return row ? { tag: "Found", value: decode(row) } : { tag: "Missing" }
    },
  }
  const id = "drive-break"
  const open = api => api.createRadio({ db, nowMs: () => clock, externals: { Playout } })
  let api = s.saved ? base : release
  let client = open(api)
  const see = () => api.radioViews.v1(client.get(id).state)
  async function reopen() {
    const before = see()
    await client.close()
    api = release
    client = open(api)
    assert.deepEqual(see(), before)
  }
  try {
    client.create(id, { station, slot, window: s.window ?? 60, daytime: s.daytime ?? true, airTime })
    assert.deepEqual(see(), opening)
    for (const [i, cut] of s.cuts.entries()) {
      const key = { eventId: "offer-" + i }
      client.offer(id, { cut }, key)
      assert.equal(client.offer(id, { cut }, key).duplicate, true)
    }
    if (s.saved === "selection") await reopen()
    const selected = see()
    if (s.skip) client.skip(id)
    else client.take(id)
    const frozen = see()
    if (frozen.prompt === "Sending") {
      client.offer(id, { cut: song })
      client.take(id)
      client.skip(id)
      assert.deepEqual(see(), frozen)
    }
    clock = airTime + (s.offset ?? -500)
    if (s.saved === "sent") {
      await assert.rejects(client.runner.pump(id), /reply connection dropped/)
      assert.deepEqual(see(), frozen)
      await reopen()
    }
    if (s.saved === "checking") {
      await client.runner.pump(id)
      assert.deepEqual(see(), panel("Checking playout", "Brass"))
      await reopen()
    }
    await client.runner.pumpUntilQuiescent(id, 6)
    assert.equal(client.get(id).wake.kind, "Blocked")
    if (late) store(late)
    const observer = new DatabaseSync(path, { readOnly: true })
    try {
      const rows = observer.prepare("SELECT * FROM playlist ORDER BY station, slot").all().map(decode)
      return { selected, frozen, result: see(), writes, reads, rows }
    } finally { observer.close() }
  } finally {
    await client.close()
    recipient.close()
    rmSync(dir, { recursive: true })
  }
}

// Pin a specific distinguishing outcome. An exception or an unrelated difference cannot count.
const witnesses = {
  day: { result: panel("Queued", "Night mix") },
  edge: { result: opening },
  tie: { result: panel("Queued", "July") },
  trim: { rows: [cue("Sunrise", 58, true)] },
  skip: { result: panel("Ready to cue", "Brass") },
  restart: { result: manual, reads: [{ station, slot: "Brass" }] },
  rival: { result: panel("Queued", "Brass"), rows: [rival] },
  cutoff: { result: panel("Queued", "Brass"), writes: 1 },
  overnight: { result: opening },
  short: { result: panel("Queued", "Tag") },
  weight: { result: panel("Queued", "Old") },
}
const sealed = process.argv[2]
if (sealed) {
  const names = cases.map(c => c.id + ".gamma").concat("baseline.txt")
  assert.deepEqual(readdirSync(sealed).sort(), names.sort())
  assert.equal(readFileSync(join(sealed, "baseline.txt"), "utf8"), cases[0].id + "\n")
}
const tmp = mkdtempSync(join(here, ".exercise-"))
try {
  let base
  for (const entry of cases) {
    const source = sealed ? readFileSync(join(sealed, entry.id + ".gamma"), "utf8") : entry.source
    assert.equal(source, entry.source, entry.id)
    const release = await import(pathToFileURL(compile({ ...entry, source }, tmp)))
    base ??= release
    const differences = []
    for (const s of schedules) {
      const observed = await execute(base, release, s)
      if (entry.test === s.name) {
        for (const [key, value] of Object.entries(witnesses[s.name])) assert.deepEqual(observed[key], value, s.name + "." + key)
      }
      if (["base", "refactor"].includes(entry.kind)) assert.deepEqual(observed, s.expected, entry.id + " " + s.name)
      else if (!isDeepStrictEqual(observed, s.expected)) differences.push(s.name)
    }
    if (entry.test !== "-") assert.ok(differences.includes(entry.test), entry.test)
    console.log(entry.id, entry.kind, differences.join(",") || "all owner examples match")
  }
  const sample = schedules.find(s => s.name === "last-ms")
  const faulty = await execute(base, base, sample, true)
  assert.deepEqual(faulty, { ...sample.expected, rows: [cue("Brass", 56)] })
  assert.notDeepEqual(faulty.rows, sample.expected.rows)
  console.log("Host error detected only in recipient. Passed", cases.length * schedules.length + 1, "runs.")
} finally { rmSync(tmp, { recursive: true }) }
