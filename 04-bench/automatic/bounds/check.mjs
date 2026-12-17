// Independent consumer of one archived "gamma verify --automatic" run.
import assert from "node:assert/strict";
import { audit } from "./audit.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { graph, limits, readArchive, sha } from "./archive.mjs";
import { certificates } from "./certificates.mjs";
import { render } from "./render.mjs";

const json = data => JSON.stringify(data, null, 2) + "\n";
const pin = "c1a2501a68ebb067dcbc442f606b2be92f3897453f1fcfdf397a21217fa28a7f";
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
  const result = requests.length ? audit(out, "Bounds.lean", code, requests.flatMap(r => r.proved), pin) : {};
  const report = {
    schema: 1, status: requests.length ? "proved" : "no-requests", file: input.report.file,
    states: g.vertices.length, edges: g.edges.length, requests, ...result,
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
