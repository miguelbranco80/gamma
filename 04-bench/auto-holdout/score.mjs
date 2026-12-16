// Keep machine results separate from any reader's interpretation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { subjects, corpusHash, digest } from "./subjects.mjs";

assert.equal(process.argv.length, 6, "node score.mjs BASELINE.json PROBE.json SINGLE_DIR PAIR_DIR");
const read = path => JSON.parse(readFileSync(path));
const [base, probe, single, pair] = process.argv.slice(2);
const manifest = read(new URL("./freeze.json", import.meta.url));
assert.equal(corpusHash, manifest.corpusSHA256);
const keys = subjects.map(({ id, source, previous }) => ({
  code: digest(corpusHash + "|" + id).slice(0, 6), id,
  sourceSHA256: digest(source), previousSHA256: digest(previous),
}));
for (const dir of [single, pair]) {
  assert.deepEqual(read(join(dir, "keys.json")), keys.toSorted((a,b) => a.code < b.code ? -1 : 1));
}
function trials(path, replay) {
  const { suite, results } = read(path);
  if (replay) {
    assert.equal(suite.tracesSHA256, digest(JSON.stringify(results.map(r => r.trials))));
    assert.deepEqual(suite, manifest);
  }
  for (const k of Object.keys(suite)) assert.deepEqual(suite[k], manifest[k]);
  assert.equal(suite.corpusSHA256, corpusHash);
  assert.equal(results.length, keys.length);
  return results.map((r, i) => {
    const { code, ...identity } = keys[i];
    for (const k of Object.keys(identity)) assert.equal(r[k], identity[k]);
    assert.equal(r.expected, subjects[i].expected);
    assert.equal(r.group, subjects[i].group);
    return r;
  });
}
function review(path, code) {
  const { report, exit } = read(join(path, code + ".json"));
  assert.equal(exit, { analyzed: 0, preserved: 0, invalid: 1, changed: 1, incompatible: 1,
    review: 1, failed: 1, unverified: 2 }[report.status]);
  return { status: report.status, exit, ...report.evidence };
}
const a = trials(base, true), b = trials(probe, false);
const rows = keys.map(({ code, id }, i) => {
  const { check, group, expected } = a[i], { automatic, compare } = b[i];
  const s = review(single, code), p = review(pair, code);
  const auto = JSON.parse(automatic.stdout);
  for (const c of [check, automatic, compare]) assert.equal(c.signal, null);
  assert.equal(auto.status, s.current.status, id);
  return {
    code, id, group, expected, check: check.status, automatic: [auto.status, automatic.status],
    diagnostics: auto.diagnostics.map(d => d.code),
    single: [s.status, s.exit], recovery: s.recovery?.status ?? null, gaps: s.recovery?.gaps?.length ?? null,
    compare: [JSON.parse(compare.stdout).status, compare.status], proof: p.proof?.status ?? null,
    pair: [p.status, p.exit],
  };
});
const tally = key => Object.fromEntries(Object.entries(Object.groupBy(rows, x => x[key][0]))
  .map(([status, hits]) => [status, hits.length]));
const totals = Object.fromEntries(["automatic", "single", "compare", "pair"].map(k => [k, tally(k)]));
console.log('{"corpusSHA256":' + JSON.stringify(corpusHash) + ',\n "totals":' + JSON.stringify(totals) +
  ',\n "rows":[\n  ' + rows.map(r => JSON.stringify(r)).join(",\n  ") + "\n ]}");
