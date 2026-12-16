import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { SqliteGammaStore } from "@gamma/runtime"

// An independent recipient owns its own SQLite file. It can reject stale
// revisions, hold a request in transit or record a move before losing a reply.
function recipient(db, input, record, disconnect, corruptStorage) {
  db.exec(`CREATE TABLE IF NOT EXISTS transfers (
    id TEXT PRIMARY KEY, body TEXT NOT NULL, result TEXT NOT NULL, reference TEXT NOT NULL
  )`)
  const add = db.prepare("INSERT INTO transfers VALUES (?, ?, ?, ?)")
  const find = db.prepare("SELECT * FROM transfers WHERE id = ?")
  const listed = db.prepare("SELECT * FROM transfers WHERE result = 'Moved' ORDER BY id")
  const proof = entry => ({
    move: { ...JSON.parse(entry.body), ...input.corrupt },
    reference: input.badReference ? "" : entry.reference
  })
  const Pool = {
    async stock(q) {
      record("stock", q)
      return input.stockError ? { tag: input.stockError } : { tag: "Counted", value: input.stock }
    },
    async space(q) {
      record("space", q)
      return input.spaceError ? { tag: input.spaceError } : { tag: "Measured", value: input.space }
    },
    async move(q) {
      record("move", q)
      const { load } = q
      const { stock, space, stale, late, lose } = input
      const valid = !stale && load.origin === stock.depot && load.destination === space.depot &&
        load.stockRevision === stock.revision && load.spaceRevision === space.revision &&
        load.units <= stock.crates && load.units <= space.crates
      const result = !valid ? "Refused" : late ? "Pending" : "Moved"
      const reply = proof({ body: JSON.stringify(load), reference: input.reference })
      const body = corruptStorage ? { ...load, units: 1 } : load
      add.run(load.transfer, JSON.stringify(body), result, input.reference)
      if (lose === "disconnect") throw disconnect
      if (lose === "timeout") return { tag: "TimedOut" }
      return valid ? { tag: "Moved", value: reply } : { tag: "Stale" }
    },
    async receipt(q) {
      record("receipt", q)
      if (input.blind && !blindOnce) {
        blindOnce = true
        return { tag: "TimedOut" }
      }
      const entry = find.get(q.transfer)
      if (!entry || entry.result === "Pending") return { tag: "Pending" }
      if (entry.result === "Refused") return { tag: "Refused" }
      return { tag: "Found", value: proof(entry) }
    }
  }
  let blindOnce = false
  return {
    Pool,
    deliver: () => db.exec("UPDATE transfers SET result = 'Moved' WHERE result = 'Pending'"),
    rows: () => listed.all().map(r => ({ load: JSON.parse(r.body), reference: r.reference }))
  }
}

// Only the caller input and clock schedule reach the driver. It does not know
// which edit is running or what, if anything, ought to be committed.
export async function* play(program, input, actions, dir, corruptStorage = false) {
  const id = "desk-17"
  const disconnect = new Error("recipient lost the connection after commit")
  let clock = 0, boot = 0, db, store, client, remote, calls
  const record = (method, request) => calls.push([method, structuredClone(request)])
  const durable = actions.some(a => a.op === "restart")
  const path = name => durable ? join(dir, name + ".sqlite") : ":memory:"
  function open() {
    db = new DatabaseSync(path("pool"))
    remote = recipient(db, input, record, disconnect, corruptStorage)
    store = new SqliteGammaStore({
      dbPath: path("desk"), bootId: "run-" + ++boot, nowMs: () => clock
    })
    client = program.createRelocate({ db: store, externals: { Pool: remote.Pool } })
  }
  async function close() {
    await client.close()
    store.close()
    db.close()
  }
  open()
  try {
    for (const action of actions) {
      calls = []
      clock = action.at ?? clock
      switch (action.op) {
        case "create": client.create(id, input.args); break
        case "scan": client.scan(id, { units: action.units, destination: action.destination }); break
        case "cancel": client.cancel(id); break
        case "pump": await client.runner.pump(id); break
        case "disconnect":
          try {
            await client.runner.pump(id)
            throw new Error("expected the adapter to disconnect")
          } catch (error) {
            if (error !== disconnect) throw error
          }
          break
        case "restart": await close(); open(); break
        case "deliver": remote.deliver(); break
        default: throw new Error("unknown action " + action.op)
      }
      yield { status: program.relocateViews.v1(client.get(id).state), calls, rows: remote.rows() }
    }
  } finally {
    await close()
  }
}
