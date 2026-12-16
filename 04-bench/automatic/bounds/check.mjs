// Independent consumer of one archived "gamma verify --automatic" run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { graph, limits, readArchive, sha } from "./archive.mjs";
import { certificates } from "./certificates.mjs";
import { render } from "./render.mjs";

const json = data => JSON.stringify(data, null, 2) + "\n";
const pin = "e936ab5fd8c1ca675b4754ce7631b10b720e1a88e90e804b0e9164f39917bbbb";
const local = resolve(import.meta.dirname, "../../../tools/lean-4.22.0/bin/lean");
const binary = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const lean = binary.includes("/") ? resolve(binary) : binary;

function prove(out, code, names) {
  const version = spawnSync(lean, ["--short-version"], { encoding: "utf8", timeout: 10000 });
  assert.ifError(version.error);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), "4.22.0", "expected Lean 4.22.0");
  assert.doesNotMatch(code, /\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(out, "Bounds.lean"), code);
  const call = spawnSync(lean, ["-DwarningAsError=true", "-j1", "Bounds.lean"],
    { cwd: out, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024 });
  const log = call.stdout + call.stderr;
  writeFileSync(join(out, "lean.log"), log);
  assert.ifError(call.error);
  assert.equal(call.status, 0, "Lean rejected the certificate. See lean.log");
  assert.deepEqual(log.trim().split(/\r?\n/), names.map(n => "'" + n + "' does not depend on any axioms"),
    "unexpected axiom audit");
  return { lean: "4.22.0", source: sha(code), template: pin, axioms: [] };
}

function check() {
  assert.equal(process.argv.length, 4, "usage: node check.mjs ARCHIVE NEW_DIRECTORY");
  const out = resolve(process.argv[3]);
  mkdirSync(out);
  const input = readArchive(resolve(process.argv[2]));
  const g = graph(input), checked = certificates(g, input.report);
  const template = readFileSync(join(import.meta.dirname, "Bounds.lean.in"), "utf8");
  assert.equal(sha(template), pin, "review changes to the Lean path theorems");
  const { code, requests, graph: data } = render(template, g, checked);
  const translated = json({ ...data, certificates: checked });
  writeFileSync(join(out, "graph.json"), translated);
  const audit = requests.length ? prove(out, code, requests.flatMap(r => r.proved)) : {};
  const report = {
    schema: 1, status: requests.length ? "proved" : "no-requests", file: input.report.file,
    states: g.vertices.length, edges: g.edges.length, requests, ...audit,
    inputs: input.hashes, graph: sha(translated), limits, openGuards: input.report.inputCoverage.openGuards,
  };
  writeFileSync(join(out, "report.json"), json(report));
  console.log(report.file, "·", report.states, "snapshots,", report.edges, "labelled steps");
  if (!requests.length) console.log("  No request operations in this model. No theorem requested.");
  for (const { operation, maxSends } of requests) {
    console.log(" ", operation, "·", maxSends === null ? "no finite limit" : "exact maximum " + maxSends);
  }
  if (requests.length) console.log("  Lean checked all finite paths of the archived graph. Counts cover queued requests only.");
  if (report.openGuards.length) console.log("  Some branches depend on data the graph leaves open.");
}

try { check(); }
catch (error) {
  console.error("Request evidence rejected.", error.message);
  process.exitCode = 1;
}
