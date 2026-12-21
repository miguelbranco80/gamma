// One committed transition, on admitted requests only.
type Desk = 1 | 2;
type Ticket = { order: number, units: number, status: string };
type Inventory = {
  available: number, fulfilled: number, first: Ticket, second: Ticket, result: string
};
type Request = { desk: Desk, order: number } &
  ({ kind: "Reserve", units: number } | { kind: "Cancel" | "Fulfil" });

function current(book: Inventory, desk: Desk): Ticket {
  return desk === 1 ? book.first : book.second;
}

function record(book: Inventory, desk: Desk, ticket: Ticket): Inventory {
  return desk === 1 ? { ...book, first: ticket, result: ticket.status }
                    : { ...book, second: ticket, result: ticket.status };
}

export function start(initial: number): Inventory {
  const blank = { order: 0, units: 0, status: "Empty" };
  return { available: initial, fulfilled: 0, first: blank, second: blank, result: "Ready" };
}

export function step(book: Inventory, e: Request): Inventory {
  const old = current(book, e.desk);
  if (e.kind === "Reserve") {
    if (e.order < old.order) return { ...book, result: "Stale" };
    if (e.order === old.order) return { ...book, result: e.units === old.units ? "Duplicate" : "Conflict" };
    if (old.status === "Held") return { ...book, result: "Busy" };
    if (e.units > book.available) {
      const denied = { order: e.order, units: e.units, status: "Short" };
      return record(book, e.desk, denied);
    }
    const held = { order: e.order, units: e.units, status: "Held" };
    const next = { ...book, available: book.available - e.units };
    return record(next, e.desk, held);
  }
  if (e.order !== old.order) return { ...book, result: "Unknown" };
  if (e.kind === "Cancel") {
    if (old.status === "Held") {
      const next = { ...book, available: book.available + old.units };
      return record(next, e.desk, { ...old, status: "Cancelled" });
    }
    return { ...book, result: old.status === "Cancelled" ? "Duplicate" : "Closed" };
  }
  if (old.status === "Held") {
    const next = { ...book, fulfilled: book.fulfilled + old.units };
    return record(next, e.desk, { ...old, status: "Fulfilled" });
  }
  return { ...book, result: old.status === "Fulfilled" ? "Duplicate" : "Closed" };
}
