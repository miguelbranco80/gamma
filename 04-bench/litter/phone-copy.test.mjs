import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { schedule } from "../delivery-audit/fixture.mjs"
import { adapters } from "./adapters.mjs"
import { edits } from "./edits.mjs"
import { observePhone } from "./phone-copy.mjs"

const gamma = join(import.meta.dirname, "../../compiler/bin/gamma")
const read = file => readFileSync(join(import.meta.dirname, file), "utf8")
const copies = { teams: "teams" }
const all = { ...copies, site: "site", date: "date", to: "recipient" }
const schema = "CREATE TABLE messages (recipient TEXT, site TEXT, date TEXT, teams INTEGER)"

test("compare the actual phone store with the committed outbox", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-phone-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const load = path => import(pathToFileURL(path).href)
  const source = read("cleanup.gamma")
  async function build(name, body) {
    const input = join(dir, name + ".gamma"), output = join(dir, name + ".ts")
    writeFileSync(input, body)
    execFileSync(gamma, ["build", input, output, "--runtime-import", import.meta.resolve("@gamma/runtime")])
    return (await load(output)).cleanupMachine
  }
  const machine = await build("baseline", source)
  const recovery = JSON.parse(execFileSync(gamma, ["recover", join(dir, "baseline.gamma"), "--json"]))
  const witness = recovery.cases.find(c => c.cut === "before-write" && c.kind === "Phone.text")
  assert.ok(witness, "No generated path to Phone.text")
  const desk = witness.prefix.find(s => s.send === "Desk.count").reply
  const choice = witness.prefix.find(s => s.input).input
  assert.equal(desk.tag, "SignedUp")
  assert.equal(choice.kind, "Choose")

  // Drive the actual adapters with generated inputs. Keep the phone open
  // across a worker restart, then observe it even when no reply returned.
  async function run({ model = machine, provider = adapters, reply = "Accepted", setup = schema,
    count = desk.value, input = choice } = {}) {
    const folder = mkdtempSync(join(dir, "run-"))
    const phone = join(folder, "phone.sqlite")
    const db = new DatabaseSync(phone)
    try {
      db.exec(setup)
      const { Desk, Phone } = provider({ count, reply }, db, [])
      const app = schedule(model, ({ kind, payload }) => {
        if (kind === "Desk.count") return Desk.count(payload)
        assert.equal(kind, "Phone.text")
        return Phone.text(payload)
      }, join(folder, "plans.sqlite"))
      return await observePhone(phone, async () => {
        let lost = false
        const history = await app.open(async runner => {
          runner.create("one", witness.args)
          await runner.pump("one")
          runner.dispatch("one", input)
          try { await runner.pump("one") }
          catch (e) {
            if (e.message !== "reply lost") throw e
            lost = true
          }
        })
        return lost ? app.open(runner => runner.pump("one")) : history
      })
    } finally {
      db.close()
      rmSync(folder, { recursive: true, force: true })
    }
  }

  // Faults and controls below evaluate the observation. The observation
  // itself reads no scenarios, manifest, board or expected team counts.
  const edit = name => {
    const [, from, to, file = "cleanup.gamma"] = edits.find(([key]) => key === name)
    assert.equal(read(file).split(from).length, 2)
    return read(file).replace(from, to)
  }
  const changed = join(dir, "changed.mjs")
  writeFileSync(changed, edit("Add one team at recipient"))
  const { adapters: h03 } = await load(changed)
  for (const [reply, event, rows] of [
    ["Accepted", "Accepted", 1], ["Refused", "Refused", 0],
    ["TimedOut", "TimedOut", 0], ["Late", "TimedOut", 1], ["Lost", "UncertainCrash", 1]
  ]) await t.test(reply, async () => {
    const a = await run({ reply }), b = await run({ provider: h03, reply })
    assert.deepEqual(a.history, b.history)
    assert.equal(a.history.commits.at(-1).event, "Phone.text::" + event)
    for (const observation of [a, b]) assert.equal(observation.after.length, rows)
    if (!rows) {
      for (const observation of [a, b]) assert.equal(observation.compare(copies).reason, "no visible commit")
      return
    }
    assert.notDeepEqual(a.after, b.after)
    assert.equal(a.compare(copies).status, "equal")
    assert.equal(b.compare(copies).status, "different")
    assert.deepEqual(b.compare(all).different, ["teams"])
    assert.equal(b.compare({ to: "recipient" }).status, "equal")
    t.diagnostic(reply + " outbox " + JSON.parse(a.history.outbox.at(-1).payload_json).teams +
      ", recipient " + a.after[0].teams + ", changed recipient " + b.after[0].teams)
  })

  await t.test("renamed column and benign metadata", async () => {
    const setup = schema.replace("teams INTEGER", "crews INTEGER, extra AS (length(site))")
    const observation = await run({ setup })
    assert.notDeepEqual(observation.after, (await run()).after)
    assert.equal(observation.compare(copies).reason, "missing field")
    assert.equal(observation.compare({ ...all, teams: "crews" }).status, "equal")
    assert.equal(observation.compare({ absent: "absent" }).reason, "missing field")
    assert.equal(observation.compare({}).reason, "missing field")
  })

  await t.test("a pinned SQLite snapshot can miss the changed commit", async () => {
    function provider(config, db, calls) {
      const { Desk, Phone } = h03(config, db, calls)
      return { Desk, Phone: { async text(payload) {
        const path = db.prepare("PRAGMA database_list").get().file
        const stale = new DatabaseSync(path, { readOnly: true })
        try {
          stale.exec("BEGIN")
          const read = stale.prepare("SELECT * FROM messages")
          assert.deepEqual(read.all(), [])
          const reply = await Phone.text(payload)
          assert.deepEqual(read.all(), [])
          return reply
        } finally { stale.close() }
      } } }
    }
    const a = await run({ provider, setup: "PRAGMA journal_mode=WAL; " + schema })
    assert.equal(a.compare(copies).status, "different")
  })

  await t.test("separate repeated sends from duplicate saves", async () => {
    const model = await build("resend", edit("Resend after restart"))
    const many = await run({ model, reply: "Lost" })
    assert.deepEqual(many.compare(copies), { requests: 2, sends: 2, rows: 2,
      status: "inconclusive", reason: "need one request and one call" })
    const setup = schema + "; CREATE TRIGGER extra AFTER INSERT ON messages BEGIN " +
      "INSERT INTO messages VALUES (NEW.recipient, NEW.site, NEW.date, NEW.teams); END"
    assert.deepEqual((await run({ setup })).compare(copies), { requests: 1, sends: 1, rows: 2,
      status: "inconclusive", reason: "multiple commits" })
  })

  await t.test("stale, missing and uncommitted evidence", async () => {
    const setup = schema + "; INSERT INTO messages VALUES ('a', 'b', 'c', " + witness.interrupted.payload.teams + ")"
    const stale = await run({ setup, reply: "Refused" })
    assert.equal(stale.compare(copies).reason, "recipient already populated")
    const a = await run()
    const missing = await observePhone(join(dir, "absent.sqlite"), () => a.history)
    assert.equal(missing.compare(copies).reason, "missing observation")
    const incomplete = await observePhone(join(dir, "absent.sqlite"), () => null)
    assert.equal(incomplete.compare(copies).reason, "missing delivery evidence")
    a.after[0].teams++
    assert.equal(a.compare(copies).status, "equal", "editing an exported row cannot alter the observation")
    const uncommitted = await run({ setup: schema + "; BEGIN" })
    assert.equal(uncommitted.history.commits.at(-1).event, "Phone.text::Accepted")
    assert.equal(uncommitted.compare(copies).reason, "no visible commit")
  })

  await t.test("incomplete or mismatched claims do not establish a copy", async () => {
    const { history } = await run()
    const path = join(dir, "evidence.sqlite")
    const connection = new DatabaseSync(path)
    try {
      connection.exec(schema)
      for (const edit of [
        h => { delete h.instance },
        h => { h.outbox.push(null) },
        h => { h.calls.push({}) },
        h => { h.calls.length++ },
        h => { h.outbox.at(-1).instance_id = "another" },
        h => { h.outbox.at(-1).attempt_id = h.calls.at(-1).claim.attemptId = 1.5 },
        h => { h.outbox.at(-1).claim_gen = h.calls.at(-1).claim.claimGen = 2 ** 54 },
        h => { h.calls.at(-1).claim.payload.teams++ },
        h => { h.outbox.at(-1).payload_json = "missing" }
      ]) {
        connection.exec("DELETE FROM messages")
        const observation = await observePhone(path, () => {
          connection.exec("INSERT INTO messages VALUES ('a','b','c',50)")
          const altered = structuredClone(history)
          edit(altered)
          return altered
        })
        assert.equal(observation.compare(copies).status, "inconclusive")
      }
    } finally { connection.close() }
    const a = await run()
    assert.equal(a.compare({ teams: ["teams"] }).status, "inconclusive")
    assert.equal(a.compare({ teams: "teams" }).status, "equal")
  })

  await t.test("a refusal can accompany a commit", async () => {
    function provider(...args) {
      const { Desk, Phone } = h03(...args)
      return { Desk, Phone: { async text(payload) {
        await Phone.text(payload)
        return { tag: "Refused" }
      } } }
    }
    const a = await run({ provider })
    assert.equal(a.history.commits.at(-1).event, "Phone.text::Refused")
    assert.equal(a.compare(copies).status, "different")
  })

  await t.test("matching a changed calculation is still a faithful copy", async () => {
    const model = await build("upstream", source.replace("teamCount(people, route.narrow)", "$& + 1"))
    const a = await run(), b = await run({ model })
    assert.notDeepEqual(a.after, b.after)
    assert.equal(b.compare(all).status, "equal")
  })

  if (process.env.GAMMA_PHONE_SWEEP === "1") await t.test("all positive counts and routes", async () => {
    let compared = 0, empty = 0
    for (const reply of ["Accepted", "Refused", "TimedOut", "Late", "Lost"]) {
      for (const narrow of [false, true]) {
        const input = { ...choice, payload: { narrow } }
        for (let count = 1; count <= 120; count++) {
          const a = await run({ count, input, reply })
          const b = await run({ count, input, reply, provider: h03 })
          assert.deepEqual(a.history, b.history)
          if (a.after.length) {
            assert.equal(a.compare(all).status, "equal")
            assert.deepEqual(b.compare(all).different, ["teams"])
            compared++
          } else {
            assert.equal(a.compare(copies).reason, "no visible commit")
            assert.equal(b.compare(copies).reason, "no visible commit")
            empty++
          }
        }
      }
    }
    assert.deepEqual({ compared, empty }, { compared: 720, empty: 480 })
  })
})
