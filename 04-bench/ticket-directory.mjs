// Host experiment for two compiled services. Only placement is shared.
// Acceptance is still the owner's SQLite commit. Once assigned, a key
// never moves, including during an outage or after cancellation.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, statSync } from "node:fs";

function identity(family, scope, id) {
  if (![family, scope, id].every(v => typeof v === "string" && v.length)) {
    throw new TypeError("Expected service, caller and request identifiers");
  }
  return JSON.stringify([family, scope, id]);
}

export class TicketDirectory {
  static create(file) {
    closeSync(openSync(file, "wx", 0o600));
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE directory (singleton INTEGER PRIMARY KEY CHECK (singleton=1), id TEXT NOT NULL);
        CREATE TABLE route (ticket TEXT PRIMARY KEY, owner TEXT NOT NULL) STRICT;`);
      db.prepare("INSERT INTO directory VALUES (1,?)").run(randomUUID());
    } finally { db.close(); }
    return new TicketDirectory(file);
  }

  constructor(file) {
    statSync(file); // opening an unavailable directory cannot create a replacement
    this.db = new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL");
      this.id = this.db.prepare("SELECT id FROM directory WHERE singleton=1").get()?.id;
      if (!this.id) throw new Error("Missing directory identity");
      this.allocate = this.db.prepare("INSERT INTO route VALUES (?,?) ON CONFLICT(ticket) DO NOTHING");
      this.lookup = this.db.prepare("SELECT owner FROM route WHERE ticket=?");
    } catch (e) { this.db.close(); throw e; }
  }

  // An owner is the database, not a process name or a filesystem path.
  // Provision empty stores, and refuse to adopt existing unmanaged tickets.
  attach(path, family, open) {
    if (!/^[a-z][a-z0-9-]*$/.test(family) || path === ":memory:") throw new Error("Need a durable service family");
    const db = new DatabaseSync(path);
    let owner;
    try {
      db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
      if (!tables.includes("ticket_home")) {
        if (tables.length) throw new Error("Unmanaged database");
        db.exec("CREATE TABLE ticket_home (singleton INTEGER PRIMARY KEY CHECK(singleton=1), " +
          "directory TEXT NOT NULL, family TEXT NOT NULL, owner TEXT NOT NULL) STRICT");
        db.prepare("INSERT INTO ticket_home VALUES (1,?,?,?)").run(this.id, family, randomUUID());
      }
      const record = db.prepare("SELECT * FROM ticket_home WHERE singleton=1").get();
      if (record.directory !== this.id || record.family !== family) throw new Error("Different directory or service");
      owner = record.owner;
      db.exec("COMMIT");
    } finally { db.close(); }
    return { owner, directory: this.id, family, service: open(path) };
  }

  reserve(family, scope, id, proposed) {
    const key = identity(family, scope, id);
    // SQLite serializes the competing inserts. There is no reassignment or
    // deletion, so the subsequent lookup cannot change its answer.
    this.allocate.run(key, proposed);
    return this.lookup.get(key).owner;
  }

  // Prefer the first available store only for new assignments. The owner
  // alone validates the submitted body and returns the original ticket.
  client(family, scope, members) {
    const available = new Map();
    for (const m of members) {
      if (m.directory !== this.id || m.family !== family || available.has(m.owner)) {
        throw new Error("Inconsistent membership");
      }
      available.set(m.owner, m.service);
    }
    const preferred = members[0]?.owner;
    const route = (id, create) => {
      const owner = create && preferred
        ? this.reserve(family, scope, id, preferred)
        : this.lookup.get(identity(family, scope, id))?.owner;
      const service = available.get(owner);
      if (!service) throw new Error("Ticket owner unavailable");
      return service.for(scope);
    };
    return {
      submit: (id, args) => route(id, true).submit(id, args),
      resume: id => route(id, false).resume(id),
    };
  }

  close() { this.db.close(); }
}
