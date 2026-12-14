// Private worker for the guarded Pi regression. The parent supplies the
// approval independently of the compiled program and the tool's request.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { defineOutcome, EvidenceError } from "../../runtime/src/index.ts";

const { createProposal } = await import(pathToFileURL(resolve("generated.ts")).href);
const rule = defineOutcome(JSON.parse(readFileSync(new URL("./proposal.outcomes.json", import.meta.url), "utf8")));
const order = JSON.parse(readFileSync("approval.json", "utf8"));
const ticket = "ticket-94";
const cut = process.argv[2];
const recipient = new DatabaseSync("recipient.sqlite");
recipient.exec("CREATE TABLE IF NOT EXISTS records (operation TEXT, id TEXT, message TEXT) STRICT");
recipient.exec("CREATE TABLE IF NOT EXISTS calls (op TEXT) STRICT");
const log = recipient.prepare("INSERT INTO calls VALUES (?)");
function statement(operation) {
  const rows = recipient.prepare("SELECT rowid AS seq, * FROM records WHERE operation = ? ORDER BY rowid").all(operation);
  return { complete: true, entries: rows.map(r => ({
    operation: r.operation, receipt: "record-" + r.seq, body: { id: r.id, text: r.message },
  })) };
}
const Tools = {
  async begin() { log.run("begin"); return { tag: "Saved" }; },
  async review() { log.run("review"); return { tag: "Checked", value: { first: "new", second: "input" } }; },
  async finish({ id, text }) {
    log.run("finish");
    if (cut === "before") process.kill(process.pid, "SIGKILL");
    recipient.prepare("INSERT INTO records VALUES (?, ?, ?)").run(order.operation, id, text);
    if (cut === "after") process.kill(process.pid, "SIGKILL");
    return { tag: "Saved" };
  },
  async receipt({ id, text }) {
    log.run("receipt");
    const row = recipient.prepare("SELECT 1 FROM records WHERE operation = ? AND id = ? AND message = ?")
      .get(order.operation, id, text);
    return { tag: row ? "Found" : "Missing" };
  },
};
const externals = rule.guard({ Tools }, {
  order(id) { assert.equal(id, ticket); return order; }, statement,
});
let clock = cut === "restart" ? 150 : 100;
const client = createProposal({ db: "worker.sqlite", externals, nowMs: () => clock });
try {
  if (cut !== "restart") {
    client.create(ticket, order.args);
    await client.runner.pumpUntilQuiescent(ticket, 8);
    assert.equal(client.get(ticket).state.tag, "Waiting");
    client.approve(ticket);
    clock += 30;
  }
  let blocked;
  try { await client.runner.pumpUntilQuiescent(ticket, 8); }
  catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    blocked = error.phase;
  }
  const value = client.get(ticket).state;
  const results = blocked ? [] : [{ operation: order.operation, value }];
  const audit = rule.audit({ orders: [order], statement: statement(order.operation), results });
  console.log(JSON.stringify({ blocked, value, audit }));
} finally {
  await client.close();
  recipient.close();
}
