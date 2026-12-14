// The adapter reports filesystem facts. PrintJob decides whether a record
// belongs to this order and whether to wait, cancel or finish.
import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function spoolFile(db, key) {
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  return join(db + ".spool", hash + ".job");
}

export function createAdapters({ db, dropReply = process.env.GAMMA_DROP_REPLY === "1" }) {
  const dir = db + ".spool";
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const Spool = {
    async inspect({ key }) {
      let text;
      try {
        text = readFileSync(spoolFile(db, key), "utf8");
      } catch (error) {
        return { tag: error.code === "ENOENT" ? "Empty" : "Unreadable" };
      }
      try {
        const record = JSON.parse(text);
        if (typeof record?.key === "string" && typeof record.content === "string") {
          return { tag: "Found", value: { key: record.key, content: record.content } };
        }
      } catch { /* A malformed job still occupies the path. */ }
      return { tag: "Unreadable" };
    },
    async create({ key, content }) {
      const tmp = join(dir, "." + randomUUID() + ".tmp");
      writeFileSync(tmp, JSON.stringify({ key, content }) + "\n", {
        flag: "wx", mode: 0o600, flush: true,
      });
      try {
        // Atomically publish only a complete file. link() rejects a taken name.
        linkSync(tmp, spoolFile(db, key));
      } catch (error) {
        if (error.code === "EEXIST") return { tag: "Occupied" };
        throw error;
      } finally {
        unlinkSync(tmp);
      }
      return { tag: dropReply ? "TimedOut" : "Saved" };
    },
  };
  return { externals: { Spool } };
}
