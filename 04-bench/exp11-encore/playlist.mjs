// One row per poll decision. A refusal preserves the earlier booking.
export function playlist(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS decisions (
      poll TEXT PRIMARY KEY, slot TEXT NOT NULL, song TEXT NOT NULL,
      turnout INTEGER NOT NULL, accepted INTEGER NOT NULL CHECK (accepted IN (0, 1))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS booked_slot ON decisions(slot) WHERE accepted = 1;
  `);
  const insert = db.prepare(`
    INSERT INTO decisions (poll, slot, song, turnout, accepted)
    VALUES (?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM decisions WHERE slot = ? AND accepted = 1))
    RETURNING accepted
  `);
  const read = db.prepare("SELECT * FROM decisions WHERE poll = ?");

  return {
    async book({ pick }) {
      const row = insert.get(pick.poll, pick.slot, pick.song, pick.turnout, pick.slot);
      return row.accepted ? { tag: "Booked", value: pick } : { tag: "Full" };
    },
    async find({ poll }) {
      const row = read.get(poll);
      if (!row) return { tag: "Missing" };
      const { accepted, ...value } = row;
      return accepted ? { tag: "Found", value } : { tag: "Refused" };
    },
  };
}
