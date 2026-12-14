import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import type { Payment, Receipt, BankReceipt } from "./host.ts";

// Independent durable fake recipients. Statements autocommit outside the service.
export class Providers {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS calls(seq INTEGER PRIMARY KEY, body TEXT);
      CREATE TABLE IF NOT EXISTS bank(op TEXT PRIMARY KEY, body TEXT, posting TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS batches(seq INTEGER PRIMARY KEY, body TEXT);
      CREATE TABLE IF NOT EXISTS ledger(op TEXT PRIMARY KEY, posting TEXT, entry TEXT UNIQUE);
    `);
  }
  post(payment: Payment): BankReceipt {
    const body = JSON.stringify(payment);
    this.db.prepare("INSERT INTO calls(body) VALUES(?)").run(body);
    const op = payment.operation;
    this.db.prepare("INSERT OR IGNORE INTO bank VALUES(?,?,?)")
      .run(op, body, "bank/" + op);
    assert.equal(this.db.prepare("SELECT body FROM bank WHERE op=?").get(op)!.body, body);
    return this.lookup(op);
  }
  lookup(operation: string): BankReceipt {
    const row = this.db.prepare("SELECT posting FROM bank WHERE op=?").get(operation);
    assert(row, "missing posting");
    return { operation, posting: String(row.posting) };
  }
  write(batch: (Payment & { posting: string })[], confirmed: number) {
    this.db.prepare("INSERT INTO batches(body) VALUES(?)").run(JSON.stringify(batch));
    for (const item of batch.slice(0, confirmed)) {
      this.db.prepare("INSERT OR IGNORE INTO ledger VALUES(?,?,?)")
        .run(item.operation, item.posting, "entry/" + item.operation);
    }
  }
  // Storage resumes the saved batch. No new submission and no regenerated keys.
  finish() {
    const row = this.db.prepare("SELECT body FROM batches ORDER BY seq DESC LIMIT 1").get()!;
    for (const item of JSON.parse(String(row.body))) {
      this.db.prepare("INSERT OR IGNORE INTO ledger VALUES(?,?,?)")
        .run(item.operation, item.posting, "entry/" + item.operation);
    }
  }
  receipt(operation: string): Receipt {
    const row = this.db.prepare("SELECT * FROM ledger WHERE op=?").get(operation);
    assert(row, "missing ledger entry");
    return { operation, posting: String(row.posting), entry: String(row.entry) };
  }
  close() { this.db.close(); }
}
