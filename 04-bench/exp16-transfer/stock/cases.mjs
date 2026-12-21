import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(new URL("./app.gamma", import.meta.url), "utf8");

function edit(id, kind, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error(`Expected one edit site for ${id}`);
  return { id, kind, source: parts.join(after) };
}

export const variants = [
  { id: "original", kind: "original", source },
  edit("reject-exact-fit", "fault", "e.units > book.available", "e.units >= book.available"),
  edit("forget-short-ticket", "fault", "record(book, e.desk, denied)", 'book with { result: "Short" }'),
  edit("accept-old-cancel", "fault",
    "on Cancel(e) => {\n      let old = current(book, e.desk)\n      if e.order != old.order",
    "on Cancel(e) => {\n      let old = current(book, e.desk)\n      if e.order > old.order"),
  edit("refund-first-quantity", "fault", "book.available + old.units", "book.available + book.first.units"),
  edit("replace-fulfilled-total", "fault", "book.fulfilled + old.units", "old.units"),
  edit("reverse-short-comparison", "safe", "e.units > book.available", "book.available < e.units"),
  edit("look-up-second-first", "safe",
    "if desk == 1 { book.first } else { book.second }",
    "if desk == 2 { book.second } else { book.first }"),
];

// Each row gives an input and the entire expected public view after that commit.
// Ticket strings list order, units and status. Reopen between steps to check persistence.
const empty = "0/0/Empty";
const scenarios = [
  ["last units", 7, [
    ["reserve", 2, 3, 5, "Held", 2, 0, empty, "3/5/Held"],
    ["reserve", 1, 3, 2, "Held", 0, 0, "3/2/Held", "3/5/Held"],
    ["fulfil", 1, 3, null, "Fulfilled", 0, 2, "3/2/Fulfilled", "3/5/Held"],
  ]],
  ["short survives restock", 6, [
    ["reserve", 1, 4, 5, "Held", 1, 0, "4/5/Held", empty],
    ["reserve", 2, 9, 3, "Short", 1, 0, "4/5/Held", "9/3/Short"],
    ["cancel", 1, 4, null, "Cancelled", 6, 0, "4/5/Cancelled", "9/3/Short"],
    ["reserve", 2, 9, 3, "Duplicate", 6, 0, "4/5/Cancelled", "9/3/Short"],
    ["reserve", 2, 10, 3, "Held", 3, 0, "4/5/Cancelled", "10/3/Held"],
  ]],
  ["late cancellation", 12, [
    ["reserve", 1, 7, 2, "Held", 10, 0, "7/2/Held", empty],
    ["cancel", 1, 7, null, "Cancelled", 12, 0, "7/2/Cancelled", empty],
    ["reserve", 1, 8, 5, "Held", 7, 0, "8/5/Held", empty],
    ["cancel", 1, 7, null, "Unknown", 7, 0, "8/5/Held", empty],
    ["reserve", 1, 7, 2, "Stale", 7, 0, "8/5/Held", empty],
  ]],
  ["unequal holds", 10, [
    ["reserve", 1, 1, 2, "Held", 8, 0, "1/2/Held", empty],
    ["reserve", 2, 1, 5, "Held", 3, 0, "1/2/Held", "1/5/Held"],
    ["cancel", 2, 1, null, "Cancelled", 8, 0, "1/2/Held", "1/5/Cancelled"],
    ["cancel", 2, 1, null, "Duplicate", 8, 0, "1/2/Held", "1/5/Cancelled"],
    ["fulfil", 2, 1, null, "Closed", 8, 0, "1/2/Held", "1/5/Cancelled"],
  ]],
  ["two shipments", 13, [
    ["reserve", 2, 4, 6, "Held", 7, 0, empty, "4/6/Held"],
    ["fulfil", 2, 4, null, "Fulfilled", 7, 6, empty, "4/6/Fulfilled"],
    ["reserve", 1, 6, 4, "Held", 3, 6, "6/4/Held", "4/6/Fulfilled"],
    ["fulfil", 1, 6, null, "Fulfilled", 3, 10, "6/4/Fulfilled", "4/6/Fulfilled"],
    ["fulfil", 1, 6, null, "Duplicate", 3, 10, "6/4/Fulfilled", "4/6/Fulfilled"],
    ["cancel", 1, 6, null, "Closed", 3, 10, "6/4/Fulfilled", "4/6/Fulfilled"],
  ]],
  ["busy retry", 9, [
    ["reserve", 1, 2, 4, "Held", 5, 0, "2/4/Held", empty],
    ["reserve", 1, 2, 4, "Duplicate", 5, 0, "2/4/Held", empty],
    ["reserve", 1, 2, 3, "Conflict", 5, 0, "2/4/Held", empty],
    ["reserve", 1, 3, 7, "Busy", 5, 0, "2/4/Held", empty],
    ["cancel", 1, 2, null, "Cancelled", 9, 0, "2/4/Cancelled", empty],
    ["reserve", 1, 3, 7, "Held", 2, 0, "3/7/Held", empty],
  ]],
  ["empty batch", 0, [
    ["reserve", 2, 1, 1, "Short", 0, 0, empty, "1/1/Short"],
    ["fulfil", 2, 1, null, "Closed", 0, 0, empty, "1/1/Short"],
    ["cancel", 2, 1, null, "Closed", 0, 0, empty, "1/1/Short"],
  ]],
  ["early close", 4, [
    ["fulfil", 1, 6, null, "Unknown", 4, 0, empty, empty],
    ["reserve", 1, 6, 3, "Held", 1, 0, "6/3/Held", empty],
    ["cancel", 2, 6, null, "Unknown", 1, 0, "6/3/Held", empty],
    ["fulfil", 1, 6, null, "Fulfilled", 1, 3, "6/3/Fulfilled", empty],
  ]],
];

const ticket = t => `${t.order}/${t.units}/${t.status}`;

export async function judge({ createWarehouse, warehouseViews }, dir) {
  const open = () => createWarehouse({ db: join(dir, "stock.sqlite"), externals: {} });
  const failures = [];
  for (const [id, initial, steps] of scenarios) {
    const rows = [["create", null, null, null, "Ready", initial, 0, empty, empty], ...steps];
    for (const [index, [action, desk, order, units, ...expected]] of rows.entries()) {
      const client = open();
      const label = `${id} #${index} ${action}`;
      try {
        const args = units === null ? { desk, order } : { desk, order, units };
        const result = action === "create" ? client.create(id, { initial }) : client[action](id, args);
        const book = warehouseViews.v1(result.state);
        const observed = [book.result, book.available, book.fulfilled, ticket(book.first), ticket(book.second)];
        const i = expected.findIndex((value, i) => value !== observed[i]);
        if (i >= 0) {
          const field = ["result", "available", "fulfilled", "first", "second"][i];
          failures.push(`${label} ${field} expected ${expected[i]}, observed ${observed[i]}`);
          break;
        }
      } finally {
        await client.close();
      }
    }
  }
  return { ran: scenarios.length, failures };
}
