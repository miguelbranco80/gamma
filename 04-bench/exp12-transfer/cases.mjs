// Each step gives the action, expected screen, displayed bikes, outbound call
// and newly committed quantity. A number in the action column advances time in ms.
const offer = (n = 4) => ["pump", "Scan", n, "inspect"];
const accept = (n = 4) => ["scan", "Reserving", n];
const issued = (n = 4) => ["pump", "Held", n, { hold: n }, n];
const lost = ["pump", "Reconciling", 4, { hold: 4 }, 4];
const found = ["pump", "Held", 4, "lookup"];
const crash = ["pump", "Reserving", 4, { hold: 4 }, 4];
const restart = ["restart", "Reserving", 4];

function trip(name, steps, stock = {}, transport = {}, request = {}) {
  return {
    name, steps, transport,
    stock: { ready: 12, floor: 3, revision: 71, open: 1, spaces: 7, ...stock },
    request: { job: "run-81", dock: "Lake", van: "V3", target: 4, ...request },
  };
}

export const trips = [
  trip("target fits", [
    offer(), accept(), ["scan", "Reserving", 4], ["cancel", "Reserving", 4],
    issued(), ["restart", "Held", 4],
  ]),
  trip("single bike request", [offer(1), accept(1), issued(1)], {}, {}, { target: 1 }),
  {
    ...trip("second shift", [
      offer(24), accept(24), ["pump", "Reconciling", 24, { hold: 24 }, 24],
      ["restart", "Reconciling", 24], ["pump", "Held", 24, "lookup"],
    ], { ready: 27, spaces: 24, revision: 106 }, { hold: "timeout" },
    { job: "run-95", dock: "Écluse", van: "V8", target: 24 }),
    prior: { serial: 46, job: "run-94", dock: "Écluse", van: "V8", bikes: 5, revision: 105 },
    expectedCode: "B-00047",
  },
  trip("last spare bike", [offer(1), accept(1), issued(1)], { ready: 4 }),
  trip("two free racks", [offer(2), accept(2), issued(2)], { spaces: 2 }),
  trip("full van", [["pump", "No capacity", 0, "inspect"]], { spaces: 0 }),
  trip("at floor", [["pump", "No capacity", 0, "inspect"]], { ready: 3 }),
  trip("below floor", [["pump", "No capacity", 0, "inspect"]], { ready: 1 }),
  trip("closed dock", [["scan", "Checking"], ["pump", "Closed", 0, "inspect"]], { open: 0 }),
  trip("early scans survive inspection retry", [
    ["wrong van", "Checking"], ["scan", "Checking"], ["pump", "Checking", 0, "inspect"],
    ["restart", "Checking"], ["pump", "Reserving", 4, "inspect"], issued(),
  ], {}, { inspect: "timeout" }),
  trip("withdraw before inspection", [["scan", "Checking"], ["cancel", "Cancelled"]]),
  trip("withdraw offer", [offer(), ["cancel", "Cancelled"]]),
  trip("wrong dock", [offer(), ["wrong dock", "Scan", 4], accept(), issued()]),
  trip("wrong van", [offer(), ["wrong van", "Scan", 4], accept(), issued()]),
  trip("mismatch does not renew timer", [
    offer(), [75_000, "Scan", 4], ["wrong pair", "Scan", 4], ["restart", "Scan", 4],
    [15_000, "Scan", 4], ["pump", "Expired"],
  ]),
  trip("scan exactly at expiry", [offer(), [90_000, "Scan", 4], ["scan", "Expired"]]),
  trip("dispatch at expiry", [
    offer(), [89_999, "Scan", 4], accept(), [1, "Reserving", 4], restart, ["pump", "Expired"],
  ]),
  trip("last millisecond after slow inspection", [
    [120_000, "Checking"], offer(), [89_999, "Scan", 4], accept(), issued(),
  ], {}, { hold: "late" }),
  trip("rider takes one before hold", [
    offer(), accept(), ["rental", "Reserving", 4], ["pump", "Stale", 0, { hold: 4 }],
  ]),
  trip("lost acknowledgement", [
    offer(), accept(), lost, ["restart", "Reconciling", 4], ["scan", "Reconciling", 4],
    ["cancel", "Reconciling", 4], found,
  ], {}, { hold: "timeout" }),
  trip("write interrupted after commit", [
    offer(), accept(), crash, restart, found,
  ], {}, { hold: "drop after" }),
  trip("write interrupted before delivery", [
    offer(), accept(), ["pump", "Reserving", 4, { hold: 4 }], restart,
    ["pump", "Call dispatch", 0, "lookup"],
  ], {}, { hold: "drop before" }),
  trip("lookup retry across restart", [
    offer(), accept(), lost, ["pump", "Reconciling", 4, "lookup"],
    ["restart", "Reconciling", 4], found,
  ], {}, { hold: "timeout", lookup: "timeout" }),
  trip("wrong quantity on issue", [
    offer(), accept(), ["pump", "Call dispatch", 0, { hold: 4 }, 4],
  ], {}, { hold: "different quantity" }),
  trip("wrong revision on lookup", [
    offer(), accept(), lost, ["pump", "Call dispatch", 0, "lookup"],
  ], {}, { hold: "timeout", lookup: "old revision" }),
  trip("empty code", [
    offer(), accept(), ["pump", "Call dispatch", 0, { hold: 4 }, 4],
  ], {}, { hold: "empty code" }),
];
