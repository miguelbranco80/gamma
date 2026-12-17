import { DatabaseSync } from "node:sqlite";

export function openCrew(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      serial TEXT NOT NULL,
      notice INTEGER NOT NULL,
      yard TEXT NOT NULL,
      UNIQUE (serial, notice)
    ) STRICT
  `);
  const insert = db.prepare(`
    INSERT INTO orders(serial, notice, yard) VALUES (?, ?, ?)
    ON CONFLICT(serial, notice) DO NOTHING
  `);
  const exact = db.prepare("SELECT id FROM orders WHERE serial = ? AND notice = ?");

  return {
    async dispatch({ serial, order }) {
      insert.run(serial, order.notice, order.yard);
      const { id } = exact.get(serial, order.notice);
      return { tag: "Issued", value: "W" + id };
    },
    async find({ serial, notice }) {
      const row = exact.get(serial, notice);
      return row ? { tag: "Found", value: "W" + row.id } : { tag: "Missing" };
    },
    close() { db.close(); },
  };
}
