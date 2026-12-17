// Owner examples. A board is [stage, chip or null, worst or null].
// Each expected meter contact is [batch, chip, timeout in milliseconds].
// Scripted answers never use data from the actual outbound request.
const batch = "Mix-81", a = "Slate-A", b = "Slate-B"
const ready = ["Ready", null, null], gone = ["Discarded", null, null]
const waiting = chip => ["Measuring", chip, null]
const retry = chip => ["Try again", chip, null]
const retint = (chip, n) => ["Retint", chip, n]
const sign = (chip, n) => ["Sign off", chip, n]
const out = (chip, n) => ["Released", chip, n]
const reading = (chip, daylight, shop, changes = {}) => ({
  tag: "Measured", value: { batch, chip, daylight, shop, calibrated: true, ...changes }
})
const missing = { tag: "Missing" }
const step = (op, input, board, call = null, result = "ok", id = null) => ({
  op, input, id, want: { board, calls: call === null ? [] : [[batch, call, 5000]], result }
})
const open = (tolerance = 42) => step("create", { batch, tolerance }, ready)
const bad = (tolerance, code = batch) =>
  step("create", { batch: code, tolerance }, null, null, "invalid")
const scan = (chip, board = waiting(chip), id, result) =>
  step("scan", { chip }, board, null, result, id)
const release = (chip, board, result) => step("release", { chip }, board, null, result)
const discard = (board = gone) => step("discard", null, board)
const restart = board => step("restart", null, board)
const read = (chip, reply, board, result) => step("pump", reply, board, chip, result)
const idle = board => step("pump", missing, board)
const hold = chip => step("hold", null, waiting(chip), chip)
const finish = (reply, board) => step("finish", reply, board)
const tick = (ms, board) => step("tick", ms, board)
const reject = reply => [
  open(), scan(a), read(a, reply, retry(a)), release(a, retry(a)),
  restart(retry(a)), scan(b), read(b, reading(b, 21, 4), sign(b, 21))
]

export const cases = {
  counter: [
    open(), release(a, ready), scan(a), scan(b, waiting(a)), release(a, waiting(a)),
    restart(waiting(a)), read(a, reading(a, 42, 12), sign(a, 42)),
    scan(b, sign(a, 42)), idle(sign(a, 42)), restart(sign(a, 42)),
    release(a, out(a, 42)), discard(out(a, 42)), scan(b, out(a, 42)),
    release(b, out(a, 42)), restart(out(a, 42)), idle(out(a, 42))
  ],
  shop: [
    open(), scan(a), read(a, reading(a, 17, 43), retint(a, 43)),
    release(a, retint(a, 43)), restart(retint(a, 43)), scan(b),
    read(b, reading(b, 20, 29), sign(b, 29)), release(a, sign(b, 29)),
    release(b, out(b, 29))
  ],
  "wrong-release": [
    open(), scan(a), read(a, reading(a, 12, 12), sign(a, 12)),
    release(batch, sign(a, 12)), release("slate-A", sign(a, 12)),
    release(a, out(a, 12))
  ],
  upper: [
    open(300), scan(a), read(a, reading(a, 301, 300), retint(a, 301)),
    scan(b), read(b, reading(b, 178, 300), sign(b, 300)), release(b, out(b, 300))
  ],
  zero: [
    open(1), scan(a), read(a, reading(a, 0, 0), sign(a, 0)),
    release(a, out(a, 0)), restart(out(a, 0))
  ],
  calibration: reject(reading(a, 1, 2, { calibrated: false })),
  batch: reject(reading(a, 1, 2, { batch: "mix-81" })),
  chip: reject(reading("slate-A", 1, 2)),
  missing: [
    open(), scan(a, waiting(a), "first"), read(a, missing, retry(a)), restart(retry(a)),
    scan(a, retry(a), "first", "duplicate"), idle(retry(a)), scan(b),
    read(b, reading(b, 12, 1), sign(b, 12)), release(b, out(b, 12))
  ],
  timeout: [
    open(), scan(a), hold(a), tick(4999, waiting(a)), tick(1, retry(a)),
    finish(reading(a, 10, 1), retry(a)), scan(a),
    read(a, reading(a, 88, 2), retint(a, 88))
  ],
  "queued-discard": [
    open(), scan(a), restart(waiting(a)), discard(), restart(gone), idle(gone),
    release(a, gone), scan(b, gone), idle(gone)
  ],
  "late-discard": [
    open(), scan(a), hold(a), discard(), finish(reading(a, 3, 2), gone),
    restart(gone), idle(gone)
  ],
  "ready-discard": [open(), discard(), scan(a, gone), idle(gone)],
  "retry-discard": [open(), scan(a), read(a, missing, retry(a)), discard(), idle(gone)],
  "retint-discard": [
    open(1), scan(b), read(b, reading(b, 2, 1), retint(b, 2)), discard(), idle(gone)
  ],
  "signoff-discard": [
    open(1), scan(b), read(b, reading(b, 1, 1), sign(b, 1)),
    discard(), release(b, gone), idle(gone)
  ],
  invalid: [
    bad(42, ""), bad(0), bad(-1), bad(301), bad(1.5), bad("40"), open(),
    scan("", ready, null, "invalid"), scan(44, ready, null, "invalid"), idle(ready),
    scan(a), read(a, reading(a, 8, 7), sign(a, 8)),
    release("", sign(a, 8), "invalid"), release(a, out(a, 8))
  ],
  malformed: [
    open(), scan(a),
    read(a, reading(a, 0, -4), waiting(a), "invalid"), restart(waiting(a)),
    read(a, reading(a, 7, 4, { calibrated: 1 }), waiting(a), "invalid"), restart(waiting(a)),
    read(a, reading("", 9, 4), waiting(a), "invalid"), restart(waiting(a)),
    read(a, reading(a, 2, 14), sign(a, 14)), release(a, out(a, 14))
  ]
}
