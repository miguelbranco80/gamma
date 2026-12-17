import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expected, histories } from "./histories.mjs";
import { observe } from "./run.mjs";

const here = import.meta.dirname;
const gamma = resolve(process.env.GAMMA ?? join(here, "../../compiler/bin/gamma"));
const sha = data => createHash("sha256").update(data).digest("hex");
const bytes = file => readFileSync(join(here, file), "utf8");
const { baseline, candidates } = JSON.parse(bytes("index.json"));
const edits = JSON.parse(bytes("edits.json"));
const traces = JSON.parse(bytes("traces.json"));
const base = bytes("desk.gamma");
assert.equal(sha(bytes("index.json")), "a3643e763d647c222af9903c440846e8852273a51421aa026311fd530965602c");
assert.equal(sha(bytes("edits.json")), "0264a2c0b89d2d56db354241c2f9677586bda41cb22d043b465113b307be0b49");
assert.deepEqual(edits.map(({ id, file, sha256 }) => ({ id, file, sha256 })), candidates);
assert.deepEqual(Object.keys(traces), candidates.map(c => c.id));
const reference = Object.fromEntries(histories.map(h => [h.name, expected(h)]));
assert.equal(sha(JSON.stringify({ histories, reference }, null, 2) + "\n"),
  "6011ca3547c9f26ef14209c65b7249bb5cfeff500bc4a2f830d766e1bc90236e");
const dir = mkdtempSync(join(here, ".bindings-"));
const outcomes = {};
let differences = 0;
try {
  for (const edit of [{ ...baseline, id: "base" }, ...edits]) {
    const { id, file, line, before, after, sha256 } = edit;
    const lines = base.split("\n");
    if (id !== "base") {
      assert.equal(lines[line - 1], before);
      lines[line - 1] = after;
    }
    const source = lines.join("\n");
    assert.equal(sha(source), sha256, id);
    const path = join(dir, file);
    const binding = join(dir, id + ".ts");
    writeFileSync(path, source, { flag: "wx" });
    execFileSync(gamma, ["check", path]);
    execFileSync(gamma, ["build", path, binding, "--local"]);
    const actual = outcomes[id] = {};
    const changed = [];
    for (const h of histories) {
      const observed = actual[h.name] = await observe(binding, h);
      if (!isDeepStrictEqual(observed, reference[h.name])) changed.push(h.name);
    }
    if (id === "base") assert.deepEqual(changed, []);
    else {
      assert.equal(changed.length ? "changed" : "same", edit.expected, id);
      assert.deepEqual(changed, traces[id].differingHistories, id);
      assert.equal(sha(JSON.stringify(actual)), traces[id].tracesSha256, id);
      differences += changed.length;
    }
  }
  // Rebuild the original, unabridged file of observations in memory.
  assert.equal(sha(JSON.stringify(outcomes) + "\n"),
    "53ccd7535827908e0c17a614c5cd65bb8a79c304ceefb384f3f7f75ba636ab79");
  console.log(Object.keys(outcomes).length, "programs ×", histories.length, "histories.",
    differences, "differing histories across", edits.filter(e => e.expected === "changed").length, "edits.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
