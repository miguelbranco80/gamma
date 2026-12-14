import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Archive, EMPTY } from "./archive.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "gamma publisher "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = Archive.init(root);
  const b = new Archive(root);
  const git = (...args: string[]) => execFileSync("git", ["--git-dir=" + a.dir, ...args]);
  return { a, b, git };
}

test("one Git ref settles competing writes and remembers a rejected attempt", t => {
  const { a, b, git } = setup(t);
  const bytes = Buffer.from([0, 1, 255, 13, 10]);
  const first = { operation: "a", channel: "Guide/λ", base: EMPTY, blob: a.stage(bytes) };
  const second = { ...first, operation: "b", blob: b.stage(Buffer.from("replacement")) };
  // B commits between A's read and its attempted update-ref with the old tip.
  assert.equal(a.apply(first, EMPTY, true, () => assert.equal(b.apply(second, EMPTY, true), "Stored")), "Moved");
  assert.equal(a.find(first), undefined);
  const winner = b.find(second)!;
  assert.equal(winner.accepted, true);
  assert.equal(a.apply(first, EMPTY, true), "Moved");
  assert.equal(a.apply(first, winner.revision, false), "Stored");
  const conflict = a.find(first)!;
  assert.deepEqual(conflict, { change: first, previous: winner.revision, accepted: false, revision: winner.revision });
  const third = { ...first, operation: "c", base: winner.revision };
  assert.equal(a.apply(third, winner.revision, true), "Stored");
  assert.equal(b.apply(first, a.head(first.channel), false), "Stored");
  assert.equal(b.apply(second, a.head(first.channel), false), "Stored");
  assert.deepEqual(b.find(first), conflict);
  assert.deepEqual(b.find(second), winner);
  assert.ok(!a.verify(first, winner));
  assert.ok(!a.verify(first, { ...conflict, accepted: true }));
  assert.throws(() => b.apply({ ...second, channel: "another" }, EMPTY, true), /different edit/);
  assert.throws(() => a.apply({ ...first, operation: "d" }, a.head(first.channel), true), /disagrees/);
  assert.deepEqual(git("show", b.head(first.channel) + ":file"), bytes);
  assert.equal(git("rev-list", "--count", "HEAD").toString().trim(), "3");
  git("fsck", "--no-dangling");
});
