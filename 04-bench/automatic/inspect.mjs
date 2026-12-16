// Measure the same programs used by bare.mjs. No assertions, policies or companion files.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { corpus, invoke } from "./bare.mjs";

assert.equal(process.argv.length, 3, "usage: node inspect.mjs NEW_DIR");
const bin = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const out = resolve(process.argv[2]);
const samples = corpus(out).filter(s => s.executable);
assert.equal(samples.length, 22);
mkdirSync(join(out, "reports"));

const rows = [];
for (const { file, sha256 } of samples) {
  const v = invoke(out, bin, ["verify", file, "--automatic", "--json"]);
  const r = JSON.parse(v.stdout);
  writeFileSync(join(out, "reports", file.replaceAll("/", "_") + ".json"), v.stdout);
  assert.equal(r.status, "analyzed", file + " " + JSON.stringify(r.diagnostics));
  assert.equal(v.status, 0);
  assert.deepEqual(r.claims, []);
  assert.equal(r.automatic.omittedContractItems, 0);
  const { states, edges, inputs, openGuards } = r.inputCoverage;
  assert.equal(states, r.distinctStates);
  const a = r.automatic;
  rows.push({
    file, sha256, states, edges, inputs, abstract: !!openGuards.length,
    requestKinds: a.requests.length, unbounded: a.requests.filter(r => r.maxSends === null).length,
    writes: a.requests.filter(r => r.kind === "write").length,
    repeatedAfterLoss: a.requests.filter(r => r.reissueAfterLoss).length,
    noTerminal: !!a.noTerminalRoute, callerWait: !!a.callerWaits.length,
    quietLoop: !!a.fairActiveLoopWithoutNewCallers,
    pendingForever: a.operations.some(op => op.sameAttemptForever),
    timerReset: a.timers.some(t => t.resetBeforeFiring),
    stranded: a.deferred.some(d => d.atTerminal)
  });
  console.log(file, states, "snapshots");
}
writeFileSync(join(out, "inspection.json"), JSON.stringify(rows, null, 2) + "\n");
for (const key of Object.keys(rows[0])) {
  if (typeof rows[0][key] !== "string") console.log(key, rows.reduce((n, r) => n + Number(r[key]), 0));
}
