// After npm run build:compiler, with Node 24 and Z3 on PATH
// node --test 04-bench/auto-holdout/radio/reply-guards.test.mjs
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { inductionPlan } from "../../../compiler/bin/model/induction.mjs"
import { compile } from "../../../compiler/bin/model/load.mjs"
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts"
import { cases, gamma } from "./prepare.mjs"

const cue = { track: "Brass", seconds: 55, fade: false, station: "Lake FM", slot: "14:30" }
const rival = { track: "June", seconds: 53, fade: true, station: "Hill FM", slot: "17:30" }
const fields = ["station", "slot", "track", "seconds", "fade"]

// For every valid handler input, assert both directions of the two
// branches. Require each branch to be independently satisfiable.
function checkGuard(plan, recovery, weak) {
  const event = recovery ? "Playout.lookup::Found" : "Playout.queue::Booked"
  const [h] = plan.handlers.filter(h => h.event === event)
  assert.equal(h.from, recovery ? "Checking" : "Sending")
  const scheduled = h.routes.find(r => r.to === "Scheduled").when
  const investigate = h.routes.find(r => r.to === "Investigate").when
  const expected = weak ? ["track"] : fields
  const terms = expected.map(key => `(= ${h.vars["input." + key]} ${h.vars["saved." + key]})`)
  const agrees = `(and ${terms.join(" ")})`
  const checks = [scheduled, investigate, `(distinct ${scheduled} ${agrees})`,
    `(distinct ${investigate} (not ${agrees}))`]
  const input = plan.smt + `(assert (and ${h.domain} ${h.valid}))\n` +
    checks.map(expr => `(push 1)\n(assert ${expr})\n(check-sat)\n(pop 1)\n`).join("")
  const result = execFileSync("z3", ["-in", "-smt2"], { input, encoding: "utf8", timeout: 5000 })
  assert.deepEqual(result.trim().split(/\r?\n/), ["sat", "sat", "unsat", "unsat"], event)
}

// Drive a real offer, write and (after timeout) read. The adapter replies
// come from literal cues, independent of the compiler and the source plan.
async function run(machine, recovery, reply) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "studio", nowMs: () => 0 })
  const runner = createRunner(machine, store, {
    execEmit: assert.fail,
    async execSend(claim) {
      if (claim.kind === "Playout.queue") {
        assert.deepEqual(claim.payload.cue, cue)
        return recovery ? { tag: "TimedOut" } : { tag: "Booked", value: reply }
      }
      assert.ok(recovery)
      assert.equal(claim.kind, "Playout.lookup")
      assert.deepEqual(claim.payload, { station: cue.station, slot: cue.slot })
      return { tag: "Found", value: reply }
    },
  })
  try {
    runner.create("break", { station: cue.station, slot: cue.slot, window: 60, daytime: true, airTime: 5000 })
    const cut = { track: "Brass", seconds: 55, licence: "*", clean: true, canFade: false }
    assert.ok(runner.dispatch("break", { kind: "Offer", payload: { cut } }).accepted)
    assert.equal(runner.dispatch("break", { kind: "Take" }).state.tag, "Sending")
    assert.equal((await runner.pump("break")).intentsDispatched, 1)
    if (recovery) {
      assert.equal(store.getState("break").state.tag, "Checking")
      assert.equal((await runner.pump("break")).intentsDispatched, 1)
    }
    return store.getState("break").state
  } finally { store.close() }
}

test("Radio compares the whole cue on each reply. The rival edit weakens recovery alone", async t => {
  const tmp = mkdtempSync(join(tmpdir(), "gamma-radio-guards-"))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const base = cases.find(c => c.kind === "base")
  const edited = cases.find(c => c.test === "rival")
  for (const entry of [base, edited]) {
    const file = join(tmp, entry.id + ".gamma")
    writeFileSync(file, entry.source)
    const plan = inductionPlan(gamma, file)
    const { bindings } = await compile(gamma, file)
    for (const recovery of [false, true]) {
      const weak = recovery && entry === edited
      checkGuard(plan, recovery, weak)
      let changed = 0
      for (let mask = 0; mask < 32; mask++) {
        const reply = Object.fromEntries(fields.map((key, bit) => [key, (mask >> bit & 1 ? rival : cue)[key]]))
        const state = await run(bindings.radioMachine, recovery, reply)
        const accepted = weak ? reply.track === cue.track : mask === 0
        assert.equal(state.tag, accepted ? "Scheduled" : "Investigate", JSON.stringify({ recovery, mask, weak }))
        if (accepted) assert.deepEqual(state.value, cue)
        if (accepted && mask) changed++
      }
      assert.equal(changed, weak ? 15 : 0)
    }
  }
})
