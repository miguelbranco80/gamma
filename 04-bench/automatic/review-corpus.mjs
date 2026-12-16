// An implementation and a whitespace-only change must receive the same
// treatment. Never infer a preserved release from a small input sample.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { corpus } from "./bare.mjs";

assert.equal(process.argv.length, 3, "usage: node review-corpus.mjs NEW_DIR");
const out = resolve(process.argv[2]);
const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const rows = [];
for (const { file, sha256 } of corpus(out).filter(e => e.executable)) {
  const edited = file.slice(0, -6) + "-edited.gamma";
  writeFileSync(join(out, edited), "\n// Untouched behavior\n" + readFileSync(join(out, file), "utf8"));
  const p = spawnSync(gamma, ["review", file, edited, "--json"], { cwd: out, encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  assert.ifError(p.error);
  assert.equal(p.signal, null);
  assert.ok([0, 1, 2].includes(p.status), p.stderr);
  const r = JSON.parse(p.stdout);
  assert.equal(p.status === 0, r.status === "preserved");
  const { proof, current, compatibility } = r.evidence;
  const row = { file, sha256, status: r.status, proof: proof?.status, compatible: compatibility?.status, graph: current?.status,
    changes: r.changes.map(x => x.kind), cause: r.error ?? r.blocked ?? proof?.error };
  if (p.status !== 0 || r.changes.length) writeFileSync(join(out, file + ".json"), p.stdout);
  console.log(file, row.status, row.changes.join(","), row.cause ?? "");
  rows.push(row);
}
writeFileSync(join(out, "reviews.json"), JSON.stringify(rows, null, 2) + "\n");
console.log(rows.filter(r => r.status === "preserved").length, "of", rows.length, "accepted");
assert.equal(rows.length, 22);
assert.ok(rows.every(r => r.status === "preserved" && !r.changes.length));
