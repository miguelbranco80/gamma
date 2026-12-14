// Each launch runs in a private directory with freshly generated bindings.
import { DatabaseSync } from "node:sqlite";
import { createPayout } from "./generated.ts";

const firstBoot = process.argv[2] === "first";
const bank = new DatabaseSync("bank.sqlite");
bank.exec("CREATE TABLE IF NOT EXISTS debits (id TEXT, cents INTEGER) STRICT");

// The bank deliberately accepts every request, even with a repeated ID.
const Bank = {
  async pay({ id, cents }) {
    const row = bank.prepare("INSERT INTO debits VALUES (?, ?)").run(id, cents);
    if (firstBoot) process.exit(42); // Committed. No reply. No graceful shutdown.
    return { tag: "Posted", value: "receipt-" + row.lastInsertRowid };
  },
  async lookup({ id }) {
    const row = bank.prepare("SELECT rowid FROM debits WHERE id = ?").get(id);
    return row ? { tag: "Found", value: "receipt-" + row.rowid } : { tag: "Missing" };
  },
};

const steps = [];
const client = createPayout({
  db: "worker.sqlite",
  externals: { Bank },
  onTrace: ({ eventKind, stateTag }) => steps.push([eventKind, stateTag]),
});

const id = "order-7";
try {
  if (firstBoot) client.create(id, { id, cents: 4200 });
  const before = client.get(id).state.tag;
  await client.runner.pump(id);
  console.log(JSON.stringify({ before, steps, after: client.get(id).state }));
} finally {
  await client.close();
  bank.close();
}
