// These are examples from the dispatcher's desk. Amounts, routes and revision
// numbers are hand supplied. No Gamma code is used to calculate a result.
const order = { origin: "Rigi", destination: "Aare", minimum: 12, maximum: 48 }
const stock = { depot: "Rigi", crates: 64, revision: "S-41" }
const space = { depot: "Aare", crates: 56, revision: "D-93" }
const transfer = "X-286"
const reference = "M-604"

const load = {
  transfer: "X-286", origin: "Rigi", destination: "Aare",
  units: 48, stockRevision: "S-41", spaceRevision: "D-93"
}
const count = ["stock", { depot: "Rigi" }]
const measure = ["space", { depot: "Aare" }]
const move = ["move", { load }]
const lookup = ["receipt", { transfer: "X-286" }]
const row = { load, reference: "M-604" }

const view = (phase, units = 0, detail = "") => ({ phase, units, detail })
const checking = view("checking")
const stopped = reason => view("stopped", 0, reason)
const offered = units => view("scan", units, "Aare")
const booking = view("booking", 48, "Aare")
const locating = view("locating", 48, "X-286")
const waiting = view("waiting", 48, "X-286")
const review = view("review", 48, "X-286")
const moved = view("moved", 48, "M-604")
const stale = stopped("stock changed")
const expired = stopped("expired")
const cancelled = stopped("cancelled")
const shortage = stopped("too few crates")

// Each action specifies the public result, outbound calls in this sweep and
// the complete recipient inventory of transfers after that action.
const expect = (status, calls = [], rows = []) => ({ status, calls, rows })
const step = (op, expected, changes = {}, options = {}) =>
  ({ action: { op, ...options }, expected, changes })
const pump = (result, changes, at) => step("pump", result, changes, { at })
const scan = (at, units, destination, result, changes) =>
  step("scan", result, changes, { at, units, destination })
const start = step("create", expect(checking))
const counted = pump(expect(checking, [count]))
const measured = pump(expect(offered(48), [measure]))
const ready = [start, counted, measured]
const accept = scan(1000, 48, "Aare", expect(booking))
const approved = [...ready, accept]
const booked = pump(expect(moved, [move], [row]))
const timedOut = pump(expect(locating, [move], [row]))
const recovered = pump(expect(moved, [lookup], [row]))
const stillOpen = pump(expect(waiting, [lookup], [row]))
const restart = (status, rows = []) => step("restart", expect(status, [], rows))
const tooLate = pump(expect(expired), {}, 90000)
const offerOnly = (status, changes = {}) => [start, counted, pump(
  expect(status, [measure]),
  Object.fromEntries(Object.entries(changes).map(([policy, value]) => [policy, expect(value, [measure])]))
)]

function scenario(name, setup, steps) {
  const { request, donor, receiver, key = transfer, ...options } = setup
  const input = {
    args: { transfer: key, order: { ...order, ...request } },
    stock: { ...stock, ...donor }, space: { ...space, ...receiver }, reference, ...options
  }
  return { name, input, steps }
}

const partial = { ...load, units: 18 }
const second = {
  transfer: "R-150", origin: "Bern", destination: "Zug", units: 30,
  stockRevision: "B-18", spaceRevision: "Z-11"
}

export const schedules = [
  scenario("ordinary", {}, [...approved, booked, restart(moved, [row]), pump(expect(moved, [], [row]))]),
  scenario("different order", {
    key: "R-150", request: { origin: "Bern", destination: "Zug", minimum: 6, maximum: 30 },
    donor: { depot: "Bern", crates: 42, revision: "B-18" },
    receiver: { depot: "Zug", crates: 35, revision: "Z-11" }, reference: "M-352"
  }, [
    start, pump(expect(checking, [["stock", { depot: "Bern" }]])),
    pump(expect(view("scan", 30, "Zug"), [["space", { depot: "Zug" }]])),
    scan(900, 30, "Zug", expect(view("booking", 30, "Zug"))),
    pump(expect(view("moved", 30, "M-352"), [["move", { load: second }]], [{ load: second, reference: "M-352" }]))
  ]),
  scenario("partial handoff", { receiver: { crates: 21 } }, [
    ...offerOnly(offered(18), { full: shortage }),
    scan(900, 18, "Aare", expect(view("booking", 18, "Aare")), { full: expect(shortage) }),
    pump(expect(view("moved", 18, "M-604"), [["move", { load: partial }]], [{ load: partial, reference }]),
      { full: expect(shortage) })
  ]),
  scenario("same depot", { request: { destination: "Rigi" } },
    [step("create", expect(stopped("invalid order"))), pump(expect(stopped("invalid order")))]),
  scenario("inverted bounds", { request: { minimum: 49 } }, [step("create", expect(stopped("invalid order")))]),
  scenario("stock offline", { stockError: "Offline" }, [start, pump(expect(stopped("stock unavailable"), [count]))]),
  scenario("space timeout", { spaceError: "TimedOut" },
    [start, counted, pump(expect(stopped("space unavailable"), [measure]))]),
  scenario("crossed stock", { donor: { depot: "Glarus" } },
    [start, pump(expect(stopped("wrong stock report"), [count]))]),
  scenario("crossed space", { receiver: { depot: "Glarus" } }, offerOnly(stopped("wrong space report"))),
  scenario("below reserve", { donor: { crates: 7 } }, offerOnly(shortage)),
  scenario("reserve binds", { donor: { crates: 32 } },
    offerOnly(offered(24), { reserve: offered(18), full: shortage })),
  scenario("accept smaller offer", { donor: { crates: 32 } }, [
    ...offerOnly(offered(24), { reserve: offered(18), full: shortage }),
    scan(900, 18, "Aare", expect(offered(24)), {
      reserve: expect(view("booking", 18, "Aare")), full: expect(shortage)
    }),
    pump(expect(offered(24)), {
      reserve: expect(view("moved", 18, "M-604"), [["move", { load: partial }]], [{ load: partial, reference }]),
      full: expect(shortage)
    })
  ]),
  scenario("odd capacity", { receiver: { crates: 23 } }, offerOnly(offered(18), { full: shortage })),
  scenario("exact minimum", { receiver: { crates: 12 } }, offerOnly(offered(12), { full: shortage })),
  scenario("minimum before rounding", { receiver: { crates: 17 }, request: { minimum: 13 } }, offerOnly(shortage)),
  scenario("odd order cap", { request: { maximum: 25 } }, offerOnly(offered(24), { full: shortage })),
  scenario("large inventories", { donor: { crates: Number.MAX_SAFE_INTEGER }, receiver: { crates: 998877 } },
    offerOnly(offered(48))),
  scenario("early scan", {}, [
    start, scan(0, 48, "Aare", expect(checking)), counted, measured, accept, booked
  ]),
  scenario("cancel in transit", {}, [start, counted, step("cancel", expect(cancelled)), pump(expect(cancelled))]),
  scenario("cancel offer", {}, [...ready, step("cancel", expect(cancelled)), pump(expect(cancelled), {}, 90000)]),
  scenario("wrong dock", {}, [
    ...ready, scan(800, 48, "Rigi", expect(offered(48))), accept, booked
  ]),
  scenario("extra stack", {}, [
    ...ready, scan(800, 54, "Aare", expect(offered(48))), accept, booked
  ]),
  scenario("bad scan preserves deadline", {}, [
    ...ready, scan(10000, 7, "Rigi", expect(offered(48))), restart(offered(48)), tooLate
  ]),
  scenario("shorter window", {}, [
    ...ready, pump(expect(offered(48)), { shorter: expect(expired) }, 45000), tooLate
  ]),
  scenario("scan exactly at expiry", {}, [...ready, scan(90000, 48, "Aare", expect(expired)), tooLate]),
  scenario("handoff at expiry", {}, [...ready, scan(40000, 48, "Aare", expect(booking)), tooLate]),
  scenario("handoff at 45 seconds", {}, [
    ...ready, scan(44000, 48, "Aare", expect(booking)),
    pump(expect(moved, [move], [row]), { shorter: expect(expired) }, 45000)
  ]),
  scenario("last millisecond", {}, [
    ...ready, scan(89999, 48, "Aare", expect(booking), { shorter: expect(expired) }),
    pump(expect(moved, [move], [row]), { shorter: expect(expired) })
  ]),
  scenario("late cancellation", {}, [
    ...approved, step("cancel", expect(booking)), scan(1500, 48, "Aare", expect(booking)), booked
  ]),
  scenario("revision conflict", { stale: true }, [...approved, pump(expect(stale, [move]))]),
  scenario("lost acknowledgement", { lose: "timeout" }, [
    ...approved, timedOut, restart(locating, [row]), step("cancel", expect(locating, [], [row])), recovered
  ]),
  scenario("abandoned claim", { lose: "disconnect" }, [
    ...approved, step("disconnect", expect(booking, [move], [row])), restart(booking, [row]), recovered
  ]),
  scenario("late commit", { lose: "timeout", late: true }, [
    ...approved, pump(expect(locating, [move])), pump(expect(waiting, [lookup])),
    restart(waiting), step("deliver", expect(waiting, [], [row])),
    pump(expect(waiting, [], [row]), {}, 30999),
    pump(expect(moved, [lookup], [row]), { slower: expect(waiting, [], [row]) }, 31000),
    pump(expect(moved, [], [row]), { slower: expect(moved, [lookup], [row]) }, 61000)
  ]),
  scenario("lookup timeout", { lose: "timeout", blind: true }, [
    ...approved, timedOut, stillOpen, step("cancel", expect(waiting, [], [row])),
    pump(expect(moved, [lookup], [row]), {}, 62000)
  ]),
  scenario("definitive refusal", { stale: true, lose: "timeout" }, [
    ...approved, pump(expect(locating, [move])), pump(expect(stale, [lookup])), pump(expect(stale), {}, 61000)
  ]),
  scenario("missing reference", { badReference: true }, [...approved, pump(expect(review, [move], [row]))]),
  scenario("misfiled receipt", { lose: "timeout", corrupt: { units: 42 } }, [
    ...approved, timedOut, pump(expect(review, [lookup], [row]))
  ]),
  scenario("wrong revision on receipt", { corrupt: { stockRevision: "S-40" } }, [
    ...approved, pump(expect(review, [move], [row]))
  ])
]
