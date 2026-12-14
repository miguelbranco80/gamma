// The desk has a separate record of labels. For this exercise, it always
// loses the first reply after a successful insert. Lookups still work.
import { DatabaseSync } from "node:sqlite";

export function createAdapters({ db }) {
  const desk = new DatabaseSync(db + ".desk.sqlite");
  desk.exec("CREATE TABLE IF NOT EXISTS labels (operation TEXT PRIMARY KEY, parcel TEXT NOT NULL)");
  const find = desk.prepare("SELECT parcel FROM labels WHERE operation=?");
  const Desk = {
    async check({ parcel }) {
      return { tag: ["P42", "P97"].includes(parcel) ? "Ready" : "Missing" };
    },
    async issue({ key, parcel }) {
      const old = find.get(key);
      if (old) {
        if (old.parcel !== parcel) throw new Error("Different parcel under the same key");
        return { tag: "Printed", value: "Label " + old.parcel };
      }
      desk.prepare("INSERT INTO labels VALUES (?, ?)").run(key, parcel);
      return { tag: "TimedOut" };
    },
    async lookup({ key }) {
      const row = find.get(key);
      return row ? { tag: "Found", value: "Label " + row.parcel } : { tag: "TimedOut" };
    },
  };
  return { externals: { Desk }, close: () => desk.close() };
}
