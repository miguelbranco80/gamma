// Run only after recording predictions. Exercise the original and every release.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

if (process.argv.length !== 3) throw new Error("Usage: node exercise.mjs RELEASE_DIRECTORY");
const dir = resolve(process.argv[2]);
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const key = join(dir, "answers.json");
assert.equal(digest(key), readFileSync(join(dir, "answers.sha256"), "utf8").split(" ")[0]);
const { original, candidates } = JSON.parse(readFileSync(key, "utf8"));
const test = join(import.meta.dirname, "dispatch.test.mjs");

function check(name, hash, example) {
  const file = join(dir, "blind", name + ".gamma");
  assert.equal(digest(file), hash);
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--test", "--test-reporter=tap", test], {
    encoding: "utf8", env: { ...process.env, DISPATCH_PROGRAM: file },
  });
  const failures = [...stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map(match => match[1]);
  assert.equal(status, example ? 1 : 0, stdout + stderr);
  if (example) assert.ok(failures.includes(example), stdout + stderr);
}

check("original", original, null);
for (const { sha256, intent, example } of candidates) {
  assert.equal(example === null, intent === "refactor");
  check(sha256, sha256, example);
}
console.log("Original and " + candidates.length + " candidates agreed with their expected tests.");
