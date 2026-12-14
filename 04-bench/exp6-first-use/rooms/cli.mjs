import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { createAdapters, rooms } from "./adapters.mjs";
import { openReserve } from "./generated.ts";

const usage = `Usage
  node cli.mjs book ID ROOM SLOT CUSTOMER [--lose-reply]
  node cli.mjs status ID
  node cli.mjs resume ID
  node cli.mjs list

Rooms are ${rooms.join(", ")}. Slots last one hour, starting on the hour in UTC.
Example
  node cli.mjs book req-1 cedar 2030-05-02T09:00Z "Ada Lovelace"`;

function parse([command, id, room, slot, customer, flag, ...extra]) {
  if ((!command || command === "--help" || command === "help") && id === undefined) return { command: "help" };
  if (command === "list" && id === undefined) return { command };
  if (!["book", "resume", "status"].includes(command) || !id) throw new Error(usage);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)) throw new Error("Use letters, digits, dots, underscores or dashes in the request ID.");
  if (command !== "book") {
    if (room !== undefined) throw new Error(usage);
    return { command, id };
  }
  if (!room || customer === undefined || extra.length || (flag !== undefined && flag !== "--lose-reply")) {
    throw new Error(usage);
  }
  if (!/^[a-zA-Z0-9-]{1,50}$/.test(room)) throw new Error("Enter a room name.");
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):00Z$/.test(slot) ||
      !Number.isFinite(Date.parse(slot)) ||
      new Date(slot).toISOString() !== slot.slice(0, -1) + ":00.000Z") {
    throw new Error("Use a valid one-hour UTC slot such as 2030-05-02T09:00Z.");
  }
  if (!customer.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(customer) || customer === "--lose-reply") {
    throw new Error("Enter a customer name on one line.");
  }
  return {
    command, id, loseReply: flag === "--lose-reply",
    body: { room: room.toLowerCase(), slot, customer: customer.trim() },
  };
}

// One Gamma service owns recovery at a time. Wait briefly for another CLI
// process to close. Only retry opening, never the commands inside a ticket.
async function openOffice(options) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      return openReserve(options);
    } catch (error) {
      // Extended SQLite busy codes such as 261 share primary code 5.
      const busy = error.name === "RecoveryOwnerError" ||
        (error.code === "ERR_SQLITE_ERROR" && (error.errcode & 0xff) === 5);
      if (!busy) throw error;
      if (Date.now() >= deadline) throw new Error("Another process is using the office. Try again with the same ID.");
      await delay(25);
    }
  }
}

async function run({ command, id, body, loseReply }) {
  if (command === "help") return console.log(usage);
  const db = resolve("tickets.sqlite");
  const calendar = createAdapters({ db, loseReply });
  try {
    if (command === "list") {
      const rows = calendar.list();
      if (!rows.length) console.log("No reservations.");
      for (const row of rows) console.log(row.slot, row.room, row.customer);
      return;
    }
    const service = await openOffice({ db, externals: calendar.externals });
    try {
      const office = service.for("office");
      const ticket = command === "book" ? office.submit(id, body) : office.resume(id);
      let view = ticket.status("v1");
      // A sweep can also advance other outstanding tickets in this database.
      // Keep a local invocation bounded if a read keeps timing out.
      for (let n = 0; command !== "status" && !view.done && n < 8; n++) {
        await service.step();
        view = ticket.status("v1");
        if (loseReply && view.status === "Recovering") break;
      }
      console.log(id, view.status, "-", view.detail);
      if (command === "status") return;
      if (!view.done) {
        console.log("Continue with node cli.mjs resume " + id);
        process.exitCode = 3;
      } else if (view.status !== "Booked") {
        process.exitCode = 2;
      }
    } finally {
      await service.close();
    }
  } finally {
    calendar.close();
  }
}

try {
  await run(parse(process.argv.slice(2)));
} catch (error) {
  if (error.name === "RequestConflictError") {
    console.error("Request conflict. This ID already has different booking details.");
    process.exitCode = 2;
  } else {
    console.error(error.name === "InstanceNotFoundError" ? "Unknown request ID." : error.message);
    process.exitCode = 1;
  }
}
