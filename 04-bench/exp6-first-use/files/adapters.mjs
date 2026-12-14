import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync,
  readSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const maxBytes = 4 * 1024 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export function destination(home, id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
    throw new Error("Use a lowercase ticket ID of 1–64 letters, digits, _ or -, starting with a letter or digit.");
  }
  return join(home, "files", id + ".bin");
}

// Bind the whole request to a stable snapshot, including across process exits.
export function snapshot(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Expected a regular file up to 4 MiB.");
    const bytes = Buffer.alloc(stat.size);
    let pos = 0;
    while (pos < bytes.length) {
      const n = readSync(fd, bytes, pos, bytes.length - pos);
      if (!n) throw new Error("File changed while reading.");
      pos += n;
    }
    const after = fstatSync(fd);
    if (after.size !== bytes.length || after.mtimeMs !== stat.mtimeMs) {
      throw new Error("File changed while reading.");
    }
    return { data: bytes.toString("base64"), sha256: sha256(bytes) };
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(dir) {
  const fd = openSync(dir, constants.O_DIRECTORY | constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// A successful link creates one complete target or fails if any entry exists.
// Never rename onto the archive path. Even a competing writer must not lose.
function publish(dir, target, bytes) {
  const temp = join(dir, "." + randomUUID() + ".part");
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, target);
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    }
    syncDirectory(dir);
    return true;
  } finally {
    unlinkSync(temp);
  }
}

export function createVault(home, onUnavailable = () => {}) {
  const dir = join(home, "files");

  function perform(ticket, action) {
    const target = destination(home, ticket);
    try {
      if (!lstatSync(dir).isDirectory()) throw new Error("Archive directory is unavailable.");
      return action(target);
    } catch (error) {
      onUnavailable(error.message);
      return { tag: "Unavailable" };
    }
  }

  return {
    async inspect({ ticket }) {
      return perform(ticket, target =>
        ({ tag: lstatSync(target, { throwIfNoEntry: false }) ? "Occupied" : "Vacant" }));
    },

    async publish({ ticket, body, digest }) {
      const bytes = Buffer.from(body, "base64");
      if (sha256(bytes) !== digest) throw new Error("Invalid snapshot digest.");
      return perform(ticket, target => {
        if (!publish(dir, target, bytes)) return { tag: "Occupied" };
        return { tag: "Stored", value: snapshot(target).sha256 };
      });
    },

    async lookup({ ticket, digest }) {
      return perform(ticket, target => {
        const stat = lstatSync(target, { throwIfNoEntry: false });
        if (!stat) return { tag: "Absent" };
        if (!stat.isFile() || stat.size > maxBytes) return { tag: "Different" };
        const actual = snapshot(target).sha256;
        if (actual !== digest) return { tag: "Different" };
        syncDirectory(dir);
        return { tag: "Found", value: actual };
      });
    },
  };
}
