// The corpus is a test driver. check.mjs accepts an arbitrary automatic
// archive and does not import this list of programs or expected counts.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sourceFacts } from "../../../compiler/bin/model/induction.mjs";
import { crosscheck } from "../../../compiler/bin/model/crosscheck.mjs";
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
  // Derive source bounds without reading this graph or its answers.
  const induction = sourceFacts(gamma, join(out, file), join(out, archive));
  assert.equal(induction.status, "proved", file + " " + induction.error);
  assert.equal(induction.outgoing.status, "analyzed", file + " " + induction.outgoing.error);
  assert.equal(induction.outgoing.stats.truncated, 0);
  const rank = induction.ranking;
  assert.ok(["proved","open","conditional"].includes(rank.status), file + " " + rank.error);
  if (rank.sufficient || rank.steps.some(s => s.finite)) assert.equal(rank.proof.requires, induction.proof.digest);
  assert.equal(induction.evaluation.status, "analyzed", file + " " + induction.evaluation.error);
  writeFileSync(join(out, archive, "induction.json"), JSON.stringify(induction, null, 2) + "\n");
  const checks = await crosscheck(gamma, join(out, file), join(out, archive), undefined, induction);
  writeFileSync(join(out, archive, "executions.json"), JSON.stringify(checks, null, 2) + "\n");
  assert.equal(checks.status, "sampled", file + " · " + JSON.stringify(checks).slice(-2000));
  const run = invoke(out, process.execPath, [checker, archive, proof]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const { requests, states, edges, status, axioms } = JSON.parse(readFileSync(join(out, proof, "report.json"), "utf8"));
  assert.equal(status, requests.length ? "proved" : "no-requests");
  if (requests.length) assert.deepEqual(axioms, []);
  assert.equal(checks.explored.induction.decisions, checks.explored.decisions);
  let direct = 0, singleReply = 0;
  for (const r of raw.automatic.requests) {
    if (r.maxSends === null) continue;
    const proof = induction.requests.find(x => x.operation === r.operation);
    assert.ok(proof, file + " omitted " + r.operation);
    if (proof.upperBound === r.maxSends) direct++;
    else {
      assert.equal(proof.withSingleReply?.upperBound, r.maxSends, file + " " + r.operation);
      singleReply++;
    }
  }
  const finite = requests.filter(r => r.maxSends !== null).length;
  assert.equal(direct + singleReply, finite);
  const unbounded = requests.length - finite;
  const theorems = requests.flatMap(r => r.proved).length;
  assert.equal(theorems, 2 * finite + unbounded);
  rows.push({ file, status, states, edges, finite, unbounded, theorems, archive, proof,
    ranking: rank.status, level: rank.sufficient, observations: checks.explored.induction.ranking,
    evaluations: induction.evaluation.counts, outgoing: checks.explored.induction.outgoing,
    fieldFacts: induction.outgoing.rows.flatMap(r => r.facts).length,
    direct, singleReply, comparisons: checks.explored.induction.comparisons,
    prerequisites: checks.explored.induction.prerequisites, proved: induction.stats.prerequisites.proved,
    decisions: checks.explored.decisions, values: checks.explored.values, copies: checks.explored.copies, answers: checks.explored.answers });
  console.log(file, "·", finite, "finite,", unbounded, "unbounded,", theorems, "theorems");
}
const total = key => rows.reduce((n, row) => n + row[key], 0);
const evaluations = Object.fromEntries(Object.keys(rows[0].evaluations).map(k =>
  [k, rows.reduce((n, row) => n + row.evaluations[k], 0)]));
const ranking = Object.fromEntries(["proved","conditional","open"].map(k => [k, rows.filter(r => r.ranking === k).length]));
const totals = { ranking, evaluations, programs: rows.length, outgoing: total("outgoing"), fieldFacts: total("fieldFacts"), empty: rows.filter(r => !r.theorems).length,
  direct: total("direct"), singleReply: total("singleReply"), comparisons: total("comparisons"),
  prerequisites: total("prerequisites"), proved: total("proved"),
  states: total("states"), edges: total("edges"), finite: total("finite"), unbounded: total("unbounded"),
  decisions: total("decisions"), values: total("values"), copies: total("copies"), answers: total("answers"), theorems: total("theorems") };
writeFileSync(join(out, "report.json"), JSON.stringify({ schema: 1, totals, rows, files }, null, 2) + "\n");
console.log(totals);
