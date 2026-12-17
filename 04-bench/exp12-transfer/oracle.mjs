import { isDeepStrictEqual } from "node:util";

// Quantities and business outcomes come directly from the crew's examples.
// Never derive expected writes from the program's commands or its answers.
export function expectations(trip) {
  const { stock, request, prior, expectedCode = "B-00001" } = trip;
  const { job, dock, van } = request;
  const order = bikes => ({ job, dock, van, bikes, revision: stock.revision });
  let rentals = 0;
  const holds = [];
  return function check([action, status, bikes = 0, call, committed = 0], panel, calls, db) {
    if (action === "rental") rentals++;
    if (committed) holds.push({ serial: prior ? prior.serial + 1 : 1, ...order(committed) });
    const reserved = holds.reduce((sum, row) => sum + row.bikes, 0);
    const expectedCalls = [];
    if (call === "inspect") expectedCalls.push(["inspect", { dock, van }]);
    if (call?.hold) expectedCalls.push(["hold", { order: order(call.hold) }]);
    if (call === "lookup") expectedCalls.push(["lookup", { job }]);
    const expected = {
      calls: expectedCalls,
      panel: { status, bikes, code: status === "Held" ? expectedCode : "" },
      docks: [{
        id: dock, ready: stock.ready - rentals - reserved, floor: stock.floor,
        revision: stock.revision + rentals + holds.length, open: stock.open,
      }],
      vans: [{ id: van, spaces: stock.spaces - reserved }],
      holds: prior ? [prior, ...holds] : holds,
    };
    const rows = table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({ ...row }));
    const actual = { calls, panel, docks: rows("docks"), vans: rows("vans"), holds: rows("holds") };
    for (const field of Object.keys(expected)) {
      if (!isDeepStrictEqual(actual[field], expected[field])) {
        return { action, field, expected: expected[field], actual: actual[field] };
      }
    }
    return null;
  };
}
