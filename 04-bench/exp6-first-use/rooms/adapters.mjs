import { DatabaseSync } from "node:sqlite";

export const rooms = ["cedar", "elm", "maple"];

// All owners are immutable. The winner of the single SQLite insert remains
// observable even if the process exits before the ticket gets its reply.
export function createAdapters({ db, loseReply = false }) {
  const calendar = new DatabaseSync(db + ".calendar.sqlite", { timeout: 2000 });
  calendar.exec(`
    CREATE TABLE IF NOT EXISTS reservations (
      room TEXT NOT NULL,
      slot TEXT NOT NULL,
      customer TEXT NOT NULL,
      operation TEXT NOT NULL UNIQUE,
      PRIMARY KEY (room, slot)
    ) STRICT
  `);
  const insert = calendar.prepare(`
    INSERT INTO reservations(room, slot, customer, operation) VALUES (?, ?, ?, ?)
    ON CONFLICT(room, slot) DO NOTHING
  `);
  const find = calendar.prepare("SELECT operation FROM reservations WHERE room=? AND slot=?");
  function lookup(room, slot) {
    const row = find.get(room, slot);
    return row ? { tag: "Holder", value: row.operation } : { tag: "Empty" };
  }

  const Calendar = {
    async check({ room }) {
      return { tag: rooms.includes(room) ? "Known" : "Unknown" };
    },
    async claim({ key, room, slot, customer }) {
      const { changes } = insert.run(room, slot, customer, key);
      if (changes && loseReply) return { tag: "TimedOut" };
      return lookup(room, slot);
    },
    async lookup({ room, slot }) {
      return lookup(room, slot);
    },
  };
  return {
    externals: { Calendar },
    list: () => calendar.prepare("SELECT slot, room, customer FROM reservations ORDER BY slot, room").all(),
    close: () => calendar.close(),
  };
}
