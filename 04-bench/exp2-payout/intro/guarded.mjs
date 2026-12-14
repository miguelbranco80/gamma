// Run this worker in a private directory with "gamma build ... generated.ts --local".
// The instance, authorized operation and payment ID deliberately differ.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { defineOutcome, EvidenceError } from "../../../runtime/src/index.ts";

const { createPayout } = await import(pathToFileURL(resolve("generated.ts")).href);
const rule = defineOutcome(JSON.parse(readFileSync(new URL("./payout.outcomes.json", import.meta.url), "utf8")));
const ticket = "job-8";
const instruction = { operation: "order-7", args: { id: "invoice-93", cents: 217 } };
const first = process.argv[2] === "first";
const bank = new DatabaseSync("bank.sqlite");
bank.exec("CREATE TABLE IF NOT EXISTS ledger (operation TEXT, id TEXT, cents INTEGER) STRICT");

function order(instanceId) {
  if (instanceId !== ticket) throw Error("Unknown ticket");
  return structuredClone(instruction);
}
function statement(operation) {
  // Scan by the independent authorization, never by the possibly wrong payee ID.
  const rows = bank.prepare("SELECT rowid, * FROM ledger WHERE operation=? ORDER BY rowid").all(operation);
  return { complete: true, entries: rows.map(({ rowid, id, cents }) => ({
    operation, body: { id, cents }, receipt: "receipt-" + rowid,
  })) };
}

const calls = [];
const Bank = {
  async pay({ id, cents }, { instanceId }) {
    calls.push("pay");
    const result = bank.prepare("INSERT INTO ledger VALUES (?, ?, ?)").run(order(instanceId).operation, id, cents);
    if (first) process.exit(42); // receipt lost after the bank commits
    return { tag: "Posted", value: "receipt-" + result.lastInsertRowid };
  },
  async lookup({ id }) {
    calls.push("lookup");
    const row = bank.prepare("SELECT rowid FROM ledger WHERE id=? ORDER BY rowid LIMIT 1").get(id);
    return row ? { tag: "Found", value: "receipt-" + row.rowid } : { tag: "Missing" };
  },
};

const externals = rule.guard({ Bank }, { order, statement });
const client = createPayout({ db: "worker.sqlite", externals });
try {
  if (first) client.create(ticket, instruction.args);
  let blocked;
  try {
    await client.runner.pump(ticket);
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    blocked = error.phase;
    process.exitCode = 1;
  }
  const value = client.get(ticket).state;
  const results = blocked ? [] : [{ operation: instruction.operation, value }];
  const history = { orders: [instruction], statement: statement(instruction.operation), results };
  const audit = rule.audit(history);
  if (audit.status !== "matched") process.exitCode = 1;
  console.log(JSON.stringify({ calls, blocked, value, history, audit }));
} finally {
  await client.close();
  bank.close();
}
