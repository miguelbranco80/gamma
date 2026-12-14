import { setTimeout as delay } from "node:timers/promises";
import { createAppointment, appointmentViews } from "./generated.ts";

const [action, id, ...extra] = process.argv.slice(2);
const usage = "Usage: node cli.mjs <open|check-in|status|watch> <visit-id>";
if (action === "--help") {
  console.log(usage);
  process.exit(0);
}
if (!["open", "check-in", "status", "watch"].includes(action) || !id?.trim() || extra.length) {
  console.error(usage);
  process.exit(2);
}

const db = process.env.VISIT_DB || "appointments.sqlite";
const client = createAppointment({ db, externals: {} });
const read = () => appointmentViews.v1(client.get(id).state);

try {
  if (action === "open" && !client.get(id)) client.create(id, {});
  if (!client.get(id)) {
    console.error("Unknown visit", id);
    process.exitCode = 1;
  } else {
    // A snapshot alone can still show the state from before an overdue timer.
    await client.runner.pump(id);
    if (action === "check-in") client.checkIn(id);
    if (action === "watch") {
      client.start();
      // The managed runner drives timers. This loop only waits for the public result.
      while (!read().finished) await delay(40);
    }
    console.log(JSON.stringify({ id, ...read() }));
  }
} finally {
  await client.close();
}
