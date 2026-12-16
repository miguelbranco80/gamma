// The corpus is a test driver. check.mjs accepts an arbitrary automatic
// archive and does not import this list of programs or expected counts.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { corpus, invoke } from "../bare.mjs";

assert.equal(process.argv.length, 3, "usage: node corpus.mjs NEW_DIRECTORY");
const out = resolve(process.argv[2]);
const gamma = process.env.GAMMA ?? resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const checker = join(import.meta.dirname, "check.mjs");
const files = corpus(out);
const samples = files.filter(f => f.executable);
assert.equal(samples.length, 22);
const rows = [];
for (const [i, { file }] of samples.entries()) {
  const archive = "model-" + i, proof = "proof-" + i;
  const build = invoke(out, gamma, ["verify", file, "--automatic", "--out", archive]);
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const raw = JSON.parse(readFileSync(join(out, archive, "report.json"), "utf8"));
  assert.equal(raw.automatic.omittedContractItems, 0);
  const run = invoke(out, process.execPath, [checker, archive, proof]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { requests, states, edges, status, axioms } = JSON.parse(readFileSync(join(out, proof, "report.json"), "utf8"));
  assert.equal(status, requests.length ? "proved" : "no-requests");
  if (requests.length) assert.deepEqual(axioms, []);
  const finite = requests.filter(r => r.maxSends !== null).length;
  const unbounded = requests.length - finite;
  const theorems = requests.flatMap(r => r.proved).length;
  assert.equal(theorems, 2 * finite + unbounded);
  rows.push({ file, status, states, edges, finite, unbounded, theorems, archive, proof });
  console.log(file, "·", finite, "finite,", unbounded, "unbounded,", theorems, "theorems");
}
const total = key => rows.reduce((n, row) => n + row[key], 0);
const totals = { programs: rows.length, empty: rows.filter(r => !r.theorems).length,
  states: total("states"), edges: total("edges"), finite: total("finite"), unbounded: total("unbounded"),
  theorems: total("theorems") };
writeFileSync(join(out, "report.json"), JSON.stringify({ schema: 1, totals, rows, files }, null, 2) + "\n");
console.log(totals);
