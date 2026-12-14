import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Archive, EMPTY } from "./archive.ts";
import { adapters } from "./adapters.ts";
import { indexerProgram } from "./generated/indexer.ts";
import { openPublish } from "./generated/publish.ts";

// Run the real adapter with just the expected-old-tip argument removed in
// a disposable directory. The competing process always uses the original.
async function unconditional(root: string) {
  const source = readFileSync(join(import.meta.dirname, "archive.ts"), "utf8");
  const original = 'this.text("update-ref", ref, commit, tip)';
  assert.equal(source.split(original).length, 2);
  const path = join(root, "unconditional.mts");
  writeFileSync(path, source.replace(original, 'this.text("update-ref", ref, commit)'));
  const copy: typeof import("./archive.ts") = await import(pathToFileURL(path).href);
  return new copy.Archive(root);
}

for (const compare of [true, false]) {
  test("two processes publishing from an empty channel " + (compare ? "retry after a race" : "can erase a confirmed decision without CAS"), async t => {
    const root = mkdtempSync(join(tmpdir(), "gamma owners "));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const normal = Archive.init(root);
    const archive = compare ? normal : await unconditional(root);
    const file = join(root, "peer.txt");
    writeFileSync(file, "peer");
    const peer = (...args: string[]) => {
      const [verb, ...rest] = args;
      const cmd = [join(import.meta.dirname, "file.ts"), verb!, root, ...rest];
      return JSON.parse(execFileSync(process.execPath, cmd, {
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000,
      }));
    };

    const io = adapters(archive);
    const attempts: string[] = [];
    let published: string | undefined;
    io.externals.Repository.apply = async ({ edit, observed, accept }) => {
      const tag = archive.apply(edit, observed, accept, () => {
        if (published) return;
        // Both programs have read the empty channel. The other completes
        // between our commit-tree and update-ref, including verification.
        assert.equal(observed, EMPTY);
        const result = peer("put", "B", "1", "guide", EMPTY, file);
        assert.equal(result.status, "Published");
        published = result.revision.value;
        assert.equal(normal.head("guide"), published);
        assert.equal(normal.read("guide").toString(), "peer");
      });
      attempts.push(tag);
      return { tag };
    };
    const service = openPublish({ db: join(root, "local.sqlite"), writer: indexerProgram, ...io });
    try {
      const blob = normal.stage(Buffer.from("local"));
      const a = service.for("A").submit("1", { channel: "guide", base: EMPTY, blob });
      for (let i = 0; i < 12; i++) {
        service.flush();
        if (await service.step() === 0) break;
      }
      assert.ok(published);
      const head = normal.head("guide");
      assert.deepEqual(attempts, compare ? ["Moved", "Stored"] : ["Stored"]);
      assert.equal(head === published, compare);
      assert.deepEqual(a.status("v1"), { status: compare ? "Conflict" : "Published", revision: { tag: "Some", value: head } });
      assert.deepEqual(peer("resume", "B", "1"), { status: "Published", revision: { tag: "Some", value: published } });
      assert.equal(normal.read("guide").toString(), compare ? "peer" : "local");
      const count = execFileSync("git", ["--git-dir=" + normal.dir, "rev-list", "--count", "HEAD"]).toString().trim();
      assert.equal(count, compare ? "2" : "1");
      assert.equal(normal.find({ operation: '["A","1"]', base: EMPTY, channel: "guide", blob })?.accepted, !compare);
    } finally { await service.close(); }
  });
}
