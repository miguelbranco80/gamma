import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath, pathToFileURL } from "node:url"
import { setup } from "./cases.mjs"

const worker = fileURLToPath(import.meta.url)
const id = "survey-1"

// The camera owns an independent, append-only SQLite file. It never checks
// the desk, suppresses repeat exposures or substitutes an expected field.
function camera(dir, clock) {
  return {
    expose({ station, episode, direction, frames }) {
      const db = new DatabaseSync(join(dir, "camera.sqlite"))
      const saved = clock.mode === "full" ? 0 : 1
      const row = db.prepare("INSERT INTO log VALUES (?, ?, ?, ?, ?, ?)")
        .run(clock.at, station, episode, direction, frames, saved)
      db.close()
      if (clock.mode === "crash") process.exit(73) // after SQLite commit, before reply
      if (clock.mode === "slow") clock.at += 2_000
      if (clock.mode === "timeout") return { timeout: true }
      return saved ? { receipt: "SD-" + row.lastInsertRowid } : { full: true }
    },
  }
}

async function open(dir, clock) {
  const { createCrossing, crossingViews } = await import(pathToFileURL(join(dir, "..", "generated.ts")))
  const { connect } = await import(pathToFileURL(join(dir, "..", "host.mjs")))
  const client = createCrossing({
    db: join(dir, "desk.sqlite"), nowMs: () => clock.at,
    externals: connect(camera(dir, clock)),
  })
  return { client, display: () => crossingViews.v1(client.get(id).state) }
}

export async function play(dir, inputs) {
  const roll = new DatabaseSync(join(dir, "camera.sqlite"))
  roll.exec("CREATE TABLE log(at INTEGER, station TEXT, episode TEXT, direction TEXT, frames INTEGER, saved INTEGER)")
  const clock = { at: 0, mode: "pump" }
  let desk = await open(dir, clock)
  try {
    desk.client.create(id, { ...setup })
    const views = [desk.display()]
    for (const [at, action] of inputs) {
      assert(at >= clock.at)
      clock.at = at
      if (typeof action === "object") desk.client.beam(id, { ...action })
      else if (action === "stop") desk.client.stop(id)
      else if (action === "reopen" || action === "crash") {
        await desk.client.close()
        if (action === "crash") {
          const child = spawnSync(process.execPath,
            ["--disable-warning=ExperimentalWarning", worker, "crash", dir, String(at)],
            { encoding: "utf8", timeout: 30_000 })
          if (child.error) throw child.error
          assert.equal(child.status, 73, child.stderr || "worker never reached the camera")
        }
        desk = await open(dir, clock)
      } else {
        assert(["pump", "full", "slow", "timeout"].includes(action))
        clock.mode = action
        await desk.client.runner.pump(id)
      }
      views.push(desk.display())
    }
    const calls = roll.prepare("SELECT * FROM log ORDER BY rowid").all().map(Object.values)
    return { views, calls }
  } finally {
    await desk.client.close()
    roll.close()
  }
}

if (process.argv[1] === worker && process.argv[2] === "crash") {
  const desk = await open(process.argv[3], { mode: "crash", at: Number(process.argv[4]) })
  await desk.client.runner.pump(id)
  await desk.client.close()
}
