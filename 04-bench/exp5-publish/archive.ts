// Local, private Git store. One ref is both the publication log and the
// operation register, so a crash cannot publish without recording its result.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Change, Receipt } from "./generated/publish.ts";

export const EMPTY = "-";
const ref = "refs/heads/publications";
const oid = /^[a-f0-9]{40}$/;
const emptyOid = "0".repeat(40);
type Decision = { change: Change; previous: string; accepted: boolean };

function git(dir: string, args: string[], input?: Buffer | string, allowMissing = false) {
  // Work exclusively in our own bare repository, even when invoked by a
  // process with a working-tree Git environment. No shell or user ref names.
  const result = spawnSync("git", ["--git-dir=" + dir, ...args], {
    input, timeout: 10_000, maxBuffer: 32 * 1024 * 1024,
    env: {
      PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Publisher", GIT_AUTHOR_EMAIL: "publisher@example.invalid",
      GIT_COMMITTER_NAME: "Publisher", GIT_COMMITTER_EMAIL: "publisher@example.invalid",
    },
  });
  if (result.error) throw result.error;
  if (allowMissing && result.status === 1) return Buffer.alloc(0);
  if (result.status !== 0) throw new Error("git " + args[0] + " failed: " + result.stderr.toString().trim());
  return result.stdout;
}

function objectId(value: string) {
  if (!oid.test(value)) throw new Error("Expected a complete staged object ID");
  return value;
}

function valid(edit: Change) {
  if (!edit.operation || !edit.channel || typeof edit.channel !== "string" || typeof edit.operation !== "string" ||
      typeof edit.blob !== "string" || typeof edit.base !== "string") throw new Error("Invalid publication");
  objectId(edit.blob);
  if (edit.base !== EMPTY) objectId(edit.base);
}

export class Archive {
  readonly dir: string;

  static init(root: string) {
    const dir = resolve(root, "versions.git");
    mkdirSync(root, { recursive: true });
    mkdirSync(dir); // refuse to reinitialize an existing store
    git(dir, ["init", "--quiet", "--bare", "--template=", "--object-format=sha1", "--initial-branch=publications"]);
    return new Archive(root);
  }

  constructor(root: string) {
    this.dir = resolve(root, "versions.git");
    if (this.text("rev-parse", "--is-bare-repository") !== "true") throw new Error("A private bare store is required");
  }

  private text(...args: string[]) {
    return git(this.dir, args).toString().trim();
  }

  stage(bytes: Buffer) {
    const blob = objectId(git(this.dir, ["hash-object", "-w", "--stdin"], bytes).toString().trim());
    // A pending request can outlive a garbage collection.
    this.text("update-ref", "refs/staged/" + blob, blob);
    return blob;
  }

  contains(blob: string) {
    if (!oid.test(blob)) return false;
    return git(this.dir, ["cat-file", "--batch-check=%(objecttype)"], blob + "\n").toString().trim() === "blob";
  }

  private tip() {
    const result = git(this.dir, ["rev-parse", "--verify", "--quiet", ref], undefined, true).toString().trim();
    return result ? objectId(result) : emptyOid;
  }

  // Replay from a single immutable snapshot. Rejected edits have their own
  // log entry. Only accepted edits advance the channel's public revision.
  private snapshot() {
    const tip = this.tip();
    const heads = new Map<string, string>();
    const results = new Map<string, Receipt>();
    if (tip !== emptyOid) {
      let parent = "";
      const rows = this.text("log", "--reverse", "--first-parent", "--format=%H%x00%P%x00%s", tip);
      for (const row of rows.split("\n")) {
        const [id, predecessor, body] = row.split("\0");
        if (!id || !body || predecessor !== parent) throw new Error("Invalid publication history");
        parent = objectId(id);
        const { change, previous, accepted } = JSON.parse(body) as Decision;
        valid(change);
        if (results.has(change.operation) || previous !== (heads.get(change.channel) ?? EMPTY) ||
            accepted !== (previous === change.base)) throw new Error("Inconsistent publication decision");
        if (accepted) heads.set(change.channel, id);
        results.set(change.operation, { change, previous, accepted, revision: accepted ? id : previous });
      }
      if (parent !== tip) throw new Error("History ended before the selected revision");
    }
    return { tip, heads, results };
  }

  head(channel: string) {
    return this.snapshot().heads.get(channel) ?? EMPTY;
  }

  read(channel: string): Buffer {
    const id = this.head(channel);
    if (id === EMPTY) throw new Error("Channel has not been published");
    return git(this.dir, ["cat-file", "blob", id + ":file"]);
  }

  private prior(edit: Change, results: Map<string, Receipt>) {
    const decision = results.get(edit.operation);
    if (decision && !isDeepStrictEqual(decision.change, edit)) throw new Error("Operation already names a different edit");
    return decision;
  }

  find(edit: Change) {
    return this.prior(edit, this.snapshot().results);
  }

  verify = (edit: Change, receipt: Receipt) => {
    const stored = this.find(edit);
    return !!stored && isDeepStrictEqual(stored, receipt) &&
      (!stored.accepted || this.text("rev-parse", "--verify", stored.revision + ":file") === edit.blob);
  };

  apply(edit: Change, observed: string, accept: boolean, beforeCommit?: () => void): "Stored" | "Moved" {
    valid(edit);
    const { heads, tip, results } = this.snapshot();
    if (this.prior(edit, results)) return "Stored";
    if (observed !== (heads.get(edit.channel) ?? EMPTY)) return "Moved";
    if (accept !== (edit.base === observed)) throw new Error("Decision disagrees with the observed base");
    if (!this.contains(edit.blob)) throw new Error("Object is missing");
    const tree = objectId(git(this.dir, ["mktree"], "100644 blob " + edit.blob + "\tfile\n").toString().trim());
    const parent = tip === emptyOid ? [] : ["-p", tip];
    const message: Decision = { change: edit, previous: observed, accepted: accept };
    const commit = objectId(git(this.dir, ["commit-tree", tree, ...parent], JSON.stringify(message) + "\n").toString().trim());
    beforeCommit?.(); // deterministic competing publisher in tests
    try {
      this.text("update-ref", ref, commit, tip);
    } catch (e) {
      if (this.tip() !== tip) return "Moved";
      throw e;
    }
    return "Stored";
  }
}
