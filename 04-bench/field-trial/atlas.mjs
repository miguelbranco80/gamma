import { DatabaseSync } from "node:sqlite";

// The recipient has its own append-only database. It does not deduplicate.
export function openAtlas(file, plan) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE sightings (
    survey TEXT, species TEXT, lead TEXT, partner TEXT, birds INTEGER, accession TEXT
  )`);
  const insert = db.prepare("INSERT INTO sightings VALUES (?, ?, ?, ?, ?, ?)");
  const search = db.prepare("SELECT * FROM sightings WHERE survey = ? AND species = ? ORDER BY rowid DESC LIMIT 1");
  const lost = new Error("adapter interrupted without delivering an answer");
  const calls = [];

  function slip({ accession, ...entry }) {
    return { entry, accession };
  }

  const Atlas = {
    async submit(args, { timeoutMs }) {
      calls.push({ method: "submit", args: structuredClone(args), timeoutMs });
      if (plan.write === "interruptBefore") throw lost;
      if (plan.write === "timeoutBefore") return { tag: "TimedOut" };
      if (plan.write === "refuse") return { tag: "Refused" };

      const { entry } = args;
      const accession = "AT-804";
      insert.run(entry.survey, entry.species, entry.lead, entry.partner, entry.birds, accession);
      if (plan.write === "interruptAfter") throw lost;
      if (plan.write === "timeoutAfter") return { tag: "TimedOut" };
      return { tag: "Accepted", value: plan.directSlip ?? { entry, accession } };
    },

    async find(args, { timeoutMs }) {
      calls.push({ method: "find", args: structuredClone(args), timeoutMs });
      if (plan.lookup === "timeout") return { tag: "TimedOut" };
      const row = search.get(args.survey, args.species);
      if (!row) return { tag: "Missing" };
      const found = slip(row);
      return { tag: "Found", value: plan.lookupSlip ?? found };
    },
  };

  return {
    Atlas, calls, lost,
    rows: () => db.prepare("SELECT * FROM sightings ORDER BY rowid").all().map(slip),
    close: () => db.close(),
  };
}
