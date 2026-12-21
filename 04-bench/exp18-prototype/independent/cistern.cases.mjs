import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const { createCistern, cisternViews } = await import(process.env.APP === "late" ? "./late-stop.ts" : "./generated.ts")
const { sampleFor } = await import(process.env.SENSOR === "round" ? "./rounded.mjs" : "./sensor.mjs")

function open(db = ":memory:") {
  return createCistern({ db, externals: {} })
}

const id = "north"
const pumping = client => cisternViews.v1(client.get(id).state)

function trace(name, samples) {
  test(name, async t => {
    const client = open()
    t.after(() => client.close())
    client.create(id, {})
    assert.equal(pumping(client), false)
    for (const [index, [mm, expected]] of samples.entries()) {
      client.sample(id, sampleFor(mm), { eventId: String(index) })
      assert.equal(pumping(client), expected, name + " after " + mm + " mm")
    }
  })
}

trace("low water starts filling and midrange holds either decision",
  [[500, false], [210, false], [200, true], [210, true], [500, true]])
trace("stop exactly at 80% after a low reading",
  [[0, true], [790, true], [800, false], [500, false], [1000, false]])
trace("fractional percentage points are dropped at the sensor",
  [[209, true], [799, true], [801, false]])
test("reject out-of-range readings without changing the decision", async t => {
  const client = open()
  t.after(() => client.close())
  client.create(id, {})
  client.sample(id, { percent: 10 })
  for (const percent of [101, -1]) {
    assert.throws(() => client.sample(id, { percent }))
    assert.equal(pumping(client), true)
  }
})
test("reopen the saved decision and ignore replay of an old high reading", async t => {
  const dir = mkdtempSync(join(process.env.TMPDIR, "cistern-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, "water.sqlite")
  const first = open(path)
  try {
    first.create(id, {})
    first.sample(id, { percent: 94 }, { eventId: "morning" })
    first.sample(id, { percent: 17 }, { eventId: "evening" })
  } finally {
    await first.close()
  }
  const second = open(path)
  try {
    assert.equal(pumping(second), true)
    const replay = second.sample(id, { percent: 94 }, { eventId: "morning" })
    assert.equal(replay.duplicate, true)
    second.sample(id, { percent: 50 }, { eventId: "night" })
    assert.equal(pumping(second), true)
  } finally {
    await second.close()
  }
})
