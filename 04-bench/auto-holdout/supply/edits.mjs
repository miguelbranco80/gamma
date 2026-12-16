// Every alternative starts with app.gamma. Each search text must occur once.
const refactor = (title, ...edits) => ({ kind: "refactor", title, edits })
const policy = (policy, title, witness, ...edits) => ({ kind: "policy", policy, title, witness, edits })
const fault = (title, witness, ...edits) => ({ kind: "fault", title, witness, edits })

const invalid = "order.origin == order.destination || order.minimum > order.maximum"
const scan = "scan.destination == offer.move.destination && scan.units == offer.move.units"
const receipt = "proof.move == expected && proof.reference != \"\""
const capacity = "let available = smaller(limit, smaller(spare, space))"
const reserve = "if stock > 8 { stock - 8 } else { 0 }"
const amount = "(available / 6) * 6"

export const alternatives = [
  refactor("Name the order validity test",
    ["fn smaller(", `fn valid_order(order: Order) -> Bool {
  order.origin != order.destination && order.minimum <= order.maximum
}

fn smaller(`],
    [invalid, "!valid_order(order)"]),
  refactor("Limit the load by space and order size before checking stock",
    [capacity, `let fits = smaller(space, limit)
  let available = smaller(fits, spare)`]),
  refactor("Separate counting stacks from counting crates",
    [amount, `let stacks = available / 6
  stacks * 6`]),
  refactor("Explain a dock match with a helper",
    ["fn valid_receipt(", `fn matches(move: Move, depot: String, units: Nat) -> Bool {
  move.units == units && move.destination == depot
}

fn valid_receipt(`],
    [scan, "matches(offer.move, scan.destination, scan.units)"]),
  refactor("Check each field of a receipt explicitly",
    [receipt, `proof.reference != "" &&
    proof.move.transfer == expected.transfer &&
    proof.move.origin == expected.origin &&
    proof.move.destination == expected.destination &&
    proof.move.units == expected.units &&
    proof.move.stock_revision == expected.stock_revision &&
    proof.move.space_revision == expected.space_revision`]),

  policy("reserve", "Leave twelve crates at the donor", "reserve binds",
    [reserve, "if stock > 12 { stock - 12 } else { 0 }"]),
  policy("full", "Reject partial loads even when they meet the minimum", "partial handoff",
    ["units < order.minimum", "units < order.maximum"]),
  policy("shorter", "Give the dock 45 seconds to confirm and hand off", "shorter window",
    ["deadline: now + 90s", "deadline: now + 45s"],
    ["after 90s => Lapsed", "after 45s => Lapsed"]),
  policy("slower", "Wait one minute between inconclusive lookups", "late commit",
    ["after 30s => Recheck", "after 60s => Recheck"]),

  fault("Check for a same-depot move only if the bounds are also wrong", "same depot",
    [invalid, invalid.replace("||", "&&")]),
  fault("Reject only reports from the opposite dock", "crossed stock",
    ["stock.depot != order.origin", "stock.depot == order.destination"]),
  fault("Check the reserve but forget to withhold it", "reserve binds",
    [reserve, "if stock > 8 { stock } else { 0 }"]),
  fault("Round to the nearest stack even if it cannot fit", "odd capacity",
    [amount, "((available + 3) / 6) * 6"]),
  fault("Forget the requested maximum", "odd order cap",
    [capacity, "let available = smaller(spare, space)"]),
  fault("Reject the exact minimum", "exact minimum",
    ["units < order.minimum", "units <= order.minimum"]),
  fault("Let a matching count override the wrong dock", "wrong dock",
    [scan, scan.replace("&&", "||")]),
  fault("Restart the countdown after a bad scan", "bad scan preserves deadline",
    ["stay Offered(offer)", "enter Offered(offer)"]),
  fault("Accept a scan at the excluded endpoint", "scan exactly at expiry",
    ["now >= offer.deadline", "now > offer.deadline"]),
  fault("Give queued work a fresh window from scan time", "handoff at expiry",
    ["safe_until: offer.deadline", "safe_until: now + 90s"]),
  fault("Copy the donor's revision into the receiver field", "different order",
    ["space_revision: space.revision", "space_revision: stock.revision"]),
  fault("Honour cancellation after the dock has accepted", "late cancellation",
    [`state Booking(move) {
    ignore Scan
    ignore Cancel`, `state Booking(move) {
    ignore Scan
    on Cancel => enter Stopped("cancelled")`]),
  fault("Treat an abandoned move as a refusal", "abandoned claim",
    ["on Pool.move::{TimedOut | UncertainCrash} => {", `on Pool.move::UncertainCrash => enter Stopped("stock changed")
    on Pool.move::TimedOut => {`]),
  fault("Treat pending as a final refusal", "late commit",
    ["on Pool.receipt::{Pending | TimedOut} => enter Delayed(move)", `on Pool.receipt::Pending => enter Stopped("stock changed")
    on Pool.receipt::TimedOut => enter Delayed(move)`]),
  fault("Use the donor as the lookup key on retry", "lookup timeout",
    ["Pool.receipt(move.transfer,", "Pool.receipt(move.origin,"]),
  fault("Accept a missing movement reference", "missing reference",
    [receipt, "proof.move == expected"]),
  fault("Check only the identifier on recovered receipts", "misfiled receipt",
    [`on Pool.receipt::Found(proof) => {
      if valid_receipt(move, proof)`, `on Pool.receipt::Found(proof) => {
      if proof.move.transfer == move.transfer`]),
  fault("Show the request ID in the receipt field", "ordinary",
    ["detail: proof.reference", "detail: proof.move.transfer"])
]
