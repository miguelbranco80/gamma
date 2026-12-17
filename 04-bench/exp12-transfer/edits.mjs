// IDs were shuffled once. The intended distinction between a policy and a
// mistake comes from the author, independently of any tool or runtime result.
const edits = [
  ["m01", "policy", "Escalate after one failed lookup instead of polling", "lookup retry across restart",
    `on Fleet.lookup::TimedOut => {
      send Fleet.lookup(order.job, timeout: 5s)
      stay Reconciling(order)
    }`,
    'on Fleet.lookup::TimedOut => { enter Finished(display("Call dispatch", 0)) }'],
  ["m02", "policy", "Require a fresh scan once the offer is visible", "early scans survive inspection retry",
    "defer Scan", "ignore Scan"],
  ["m03", "fault", "Accept a scan matching only one ID", "wrong dock",
    "scan.dock == dock && scan.van == van", "scan.dock == dock || scan.van == van"],
  ["m04", "fault", "Validate just the job on the permit", "wrong revision on lookup",
    "permit.order == order", "permit.order.job == order.job"],
  ["m05", "control", "Read quantity from the matching permit", null,
    'status: "Held", bikes: order.bikes', 'status: "Held", bikes: permit.order.bikes'],
  ["m06", "fault", "Let cancellation hide a potentially committed hold", "lost acknowledgement",
    "state Reconciling(order) {\n    ignore Scan\n    ignore Cancel",
    'state Reconciling(order) {\n    ignore Scan\n    on Cancel => { enter Finished(display("Cancelled", 0)) }'],
  ["m07", "fault", "Recompute the cutoff at scan time", "dispatch at expiry",
    "safe_until: offer.deadline", "safe_until: now + 90s"],
  ["m08", "fault", "Use dock inventory in place of rack count", "two free racks",
    "smaller(target, s.spaces)", "smaller(target, s.ready)"],
  ["m09", "policy", "Make dispatch all or nothing", "two free racks",
    "if bikes == 0", "if bikes < target"],
  ["m10", "fault", "Accept a scan in the first excluded millisecond", "scan exactly at expiry",
    "now >= offer.deadline", "now > offer.deadline"],
  ["m11", "fault", "Retry lookup under the vehicle ID", "lookup retry across restart",
    "send Fleet.lookup(order.job, timeout: 5s)\n      stay Reconciling(order)",
    "send Fleet.lookup(order.van, timeout: 5s)\n      stay Reconciling(order)"],
  ["m12", "fault", "Restart the timer on a mismatched scan", "mismatch does not renew timer",
    "stay Scanning(offer)", "enter Scanning(offer)"],
  ["m13", "control", "Cap spare inventory by truck space before applying target", null,
    "smaller(s.ready - s.floor, smaller(target, s.spaces))",
    "smaller(smaller(s.spaces, s.ready - s.floor), target)"],
  ["m14", "control", "Express scan acceptance by excluding mismatches", null,
    "scan.dock == dock && scan.van == van", "!(scan.dock != dock || scan.van != van)"],
  ["m15", "policy", "Keep one additional bike for walk-up riders", "last spare bike",
    "smaller(s.ready - s.floor,", "smaller(s.ready - s.floor - 1,"],
  ["m16", "control", "Name the order before queueing and saving it", null,
    `send Fleet.hold(offer.order, timeout: 5s, safe_until: offer.deadline)
          enter Reserving(offer.order)`,
    `let order = offer.order
          send Fleet.hold(order, timeout: 5s, safe_until: offer.deadline)
          enter Reserving(order)`],
];

const adapters = [
  ["h01", "host", "Reserve one rack regardless of load", "target fits",
    "reserve.run(bikes, van)", "reserve.run(1, van)"],
  ["h02", "host", "Search the van column using a job ID", "write interrupted after commit",
    "SELECT * FROM holds WHERE job = ?", "SELECT * FROM holds WHERE van = ?"],
];

function change(source, [id, kind, intent, witness, before, after]) {
  if (source.split(before).length !== 2) throw new Error(`Expected one edit site for ${id}`);
  const updated = source.replace(before, after);
  const lines = updated.split("\n");
  const line = 1 + source.split("\n").findIndex((text, i) => text !== lines[i]);
  return { id, kind, intent, witness, line, source: updated };
}

export function programs(source) {
  return [
    { id: "original", kind: "original", source },
    ...edits.map(edit => change(source, edit)),
  ];
}

export function hosts(source) {
  return adapters.map(edit => change(source, edit));
}
