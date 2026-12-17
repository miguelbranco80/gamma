function permit(serial, order) {
  return { order, code: `B-${String(serial).padStart(5, "0")}` };
}

// The fleet owns both balances. Only it can promise the two reservations together.
export function openFleet(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS docks (
      id TEXT PRIMARY KEY, ready INTEGER NOT NULL CHECK (ready >= 0),
      floor INTEGER NOT NULL, revision INTEGER NOT NULL, open INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS vans (
      id TEXT PRIMARY KEY, spaces INTEGER NOT NULL CHECK (spaces >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS holds (
      serial INTEGER PRIMARY KEY, job TEXT NOT NULL UNIQUE, dock TEXT NOT NULL,
      van TEXT NOT NULL, bikes INTEGER NOT NULL CHECK (bikes > 0), revision INTEGER NOT NULL
    ) STRICT;
  `);
  const supply = db.prepare(`
    SELECT ready, floor, spaces, revision FROM docks CROSS JOIN vans
    WHERE docks.id = ? AND vans.id = ? AND open = 1
  `);
  const debit = db.prepare("UPDATE docks SET ready = ready - ?, revision = revision + 1 WHERE id = ?");
  const reserve = db.prepare("UPDATE vans SET spaces = spaces - ? WHERE id = ?");
  const save = db.prepare("INSERT INTO holds(job, dock, van, bikes, revision) VALUES (?, ?, ?, ?, ?)");
  const find = db.prepare("SELECT * FROM holds WHERE job = ?");

  return {
    async inspect({ dock, van }) {
      const row = supply.get(dock, van);
      return row ? { tag: "Open", value: { ...row } } : { tag: "Closed" };
    },

    async hold({ order }) {
      const { job, dock, van, bikes, revision } = order;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = supply.get(dock, van);
        if (!row || row.revision !== revision || bikes < 1 ||
            row.ready - bikes < row.floor || row.spaces < bikes) {
          return { tag: "Stale" };
        }
        const { lastInsertRowid } = save.run(job, dock, van, bikes, revision);
        debit.run(bikes, dock);
        reserve.run(bikes, van);
        db.exec("COMMIT");
        return { tag: "Issued", value: permit(lastInsertRowid, order) };
      } finally {
        if (db.isTransaction) db.exec("ROLLBACK");
      }
    },

    async lookup({ job }) {
      const row = find.get(job);
      if (!row) return { tag: "Missing" };
      const { serial, ...order } = row;
      return { tag: "Found", value: permit(serial, order) };
    },
  };
}
