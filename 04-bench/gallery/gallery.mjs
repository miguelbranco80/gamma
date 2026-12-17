import { DatabaseSync } from "node:sqlite";

// The gallery records every call. A separate row makes the clip public.
// Deliberately no duplicate suppression, so a repeated call leaves evidence.
export function openGallery(path, mode) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE requests (id INTEGER PRIMARY KEY, tape TEXT, start INTEGER, seconds INTEGER, byline TEXT);
    CREATE TABLE exhibits (request INTEGER PRIMARY KEY, link TEXT);
  `);
  return {
    post(tape, start, seconds, byline) {
      const id = db.prepare("INSERT INTO requests VALUES (NULL, ?, ?, ?, ?)")
        .run(tape, start, seconds, byline).lastInsertRowid;
      if (mode === "refuse") return null;
      if (mode === "silent") return new Promise(() => {});
      const link = "/exhibits/" + id;
      db.prepare("INSERT INTO exhibits VALUES (?, ?)").run(id, link);
      if (mode === "disconnect") throw new Error("connection lost after commit");
      return link;
    },
    close() { db.close(); },
  };
}

// Reopen independently of both the gallery writer and the Gamma database.
export function readGallery(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(`
      SELECT tape, start, seconds, byline, link
      FROM requests LEFT JOIN exhibits ON request = id ORDER BY id
    `).all().map(row => Object.values(row));
  } finally {
    db.close();
  }
}
