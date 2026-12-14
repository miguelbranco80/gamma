// A cooperating *test recipient*. The row IS the effect. A local row
// followed by an HTTP call would leave a crash window between the two.
import assert from "node:assert/strict";

function encode(body) {
  assert.ok(typeof body.id === "string" && body.id && Object.keys(body).length === 2);
  if (Object.hasOwn(body, "cents")) {
    assert.ok(Number.isSafeInteger(body.cents) && body.cents > 0);
    return JSON.stringify({ id: body.id, cents: body.cents });
  }
  assert.equal(typeof body.text, "string");
  return JSON.stringify({ id: body.id, text: body.text });
}

export function install(db, orders) {
  db.exec(`
    CREATE TABLE approvals (
      operation TEXT PRIMARY KEY, body TEXT NOT NULL, UNIQUE(operation, body)
    ) STRICT;
    CREATE TABLE entries (
      serial INTEGER PRIMARY KEY, operation TEXT NOT NULL UNIQUE, body TEXT NOT NULL,
      FOREIGN KEY(operation, body) REFERENCES approvals(operation, body)
    ) STRICT;
  `);
  const approve = db.prepare("INSERT INTO approvals VALUES (?, ?)");
  for (const { operation, body } of orders) approve.run(operation, encode(body));
}

export function writer(db) {
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
  // A single statement makes the authorized, first insert atomic. Both
  // tables are append-only. Exact replays read the original receipt.
  const insert = db.prepare(`
    INSERT INTO entries(operation, body)
      SELECT operation, body FROM approvals WHERE operation = ? AND body = ?
      ON CONFLICT(operation) DO NOTHING
  `);
  const receipt = db.prepare("SELECT serial FROM entries WHERE operation = ? AND body = ?");
  return (operation, body) => {
    const payload = encode(body);
    insert.run(operation, payload);
    const row = receipt.get(operation, payload);
    return row ? "receipt-" + row.serial : null;
  };
}
