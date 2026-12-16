import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) throw Error("Usage: node prepare.mjs NEW_DIR");
const app = readFileSync(new URL("app.gamma", import.meta.url), "utf8");
const cases = [];
const sources = new Set();
mkdirSync(out);

function add(id, kind, note, ...edits) {
  let code = app;
  for (const [before, after] of edits) {
    assert.equal(code.split(before).length, 2, id + " needs one match for " + before);
    code = code.replace(before, after);
  }
  assert(!sources.has(code), "duplicate source " + id);
  sources.add(code);
  writeFileSync(join(out, id + ".gamma"), code, { flag: "wx" });
  cases.push({ id, kind, note });
}

const valid = 'slot.parcel == parcel && slot.station == station && slot.bay != "" && slot.lease != ""';
const release = "send Locker.release(offer.slot, timeout: 4s, safe_until: offer.deadline)";
const trace = "send Locker.history(slot, timeout: 3s)";
const sameBay = "proof.slot.parcel == slot.parcel && proof.slot.station == slot.station && proof.slot.bay == slot.bay";

add("base", "baseline", "One pickup for the exact assignment within a minute.");
add("p01", "fault", "Trust the directory to return a slot at the requested station.",
  ["slot.station == station && ", ""]);
add("p02", "equivalent", "Extract the assignment check and use a local binding.",
  ["event {", `fn usable(slot: Slot, parcel: String, station: String) -> Bool {
  ${valid}
}

event {`],
  ["if " + valid, "let ok = usable(slot, parcel, station)\n      if ok"]);
add("p03", "fault", "Start the dispatch allowance at the scan instead of assignment.",
  [release, release.replace("offer.deadline", "now + 60s")]);
add("p04", "intentional", "Let a customer scan before location completes and honor that scan on assignment.",
  ["state Finding {\n    ignore Scan", "state Finding {\n    defer Scan"]);
add("p05", "fault", "Look up a lost reply using the parcel label as the lease.",
  [trace, "send Locker.history(slot with { lease: parcel }, timeout: 3s)"]);
add("p06", "equivalent", "Check each field of the slot explicitly and test the slip first.",
  ['proof.slot == slot && proof.slip != ""', 'proof.slip != "" && ' + sameBay + " && proof.slot.lease == slot.lease"]);
add("p07", "fault", "Match evidence by parcel and location across all leases.",
  ["proof.slot == slot", sameBay]);
add("p08", "fault", "Re-enter the scan screen on a mismatch and restart its timer.",
  ["stay Offered(offer)", "enter Offered(offer)"]);
add("p09", "equivalent", "Separate the worker failure and network timeout handlers.",
  ["on Locker.release::{TimedOut | UncertainCrash}", `on Locker.release::UncertainCrash => {
      ${trace}
      enter Tracing(slot)
    }
    on Locker.release::TimedOut`]);
add("p10", "fault", "Permit cancellation while reconciling a possibly completed opening.",
  ["state Tracing(slot) {\n    ignore Scan\n    ignore Cancel", `state Tracing(slot) {
    ignore Scan
    on Cancel => { enter Cancelled }`]);
add("p11", "intentional", "Give customers ninety seconds to scan and start the release.",
  ["deadline: now + 60s", "deadline: now + 90s"], ["after 60s", "after 90s"]);
add("p12", "fault", "Accept the scan at the exact instant that dispatch is forbidden.",
  ["now >= offer.deadline", "now > offer.deadline"]);
add("p13", "equivalent", "Handle a matching scan first and name its assigned slot.",
  [`if scan.bay != offer.slot.bay { stay Offered(offer) }
        else {
          ${release}
          enter Releasing(offer.slot)
        }`, `if scan.bay == offer.slot.bay {
          let chosen = offer.slot
          send Locker.release(chosen, timeout: 4s, safe_until: offer.deadline)
          enter Releasing(chosen)
        } else { stay Offered(offer) }`]);
add("p14", "fault", "Display the lease in place of a recovered receipt.",
  [`on Locker.history::Found(proof) => {
      if confirms(slot, proof) { enter Opened(proof.slip) }`, `on Locker.history::Found(proof) => {
      if confirms(slot, proof) { enter Opened(slot.lease) }`]);
add("p15", "fault", "Take an empty history as permission to retry before a late opening arrives.",
  ["on Locker.history::{Absent | TimedOut} => { enter Refer }", `on Locker.history::Absent => {
      send Locker.release(slot, timeout: 4s, safe_until: now + 4s)
      enter Releasing(slot)
    }
    on Locker.history::TimedOut => { enter Refer }`]);

writeFileSync(join(out, "cases.json"), JSON.stringify(cases, null, 2) + "\n", { flag: "wx" });
