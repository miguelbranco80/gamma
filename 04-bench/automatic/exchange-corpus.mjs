// Measure scope separately from exchange-audit.mjs, which runs its own
// finite independent schedules. Keep all answers, including unsupported rows.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { corpus, invoke } from "./bare.mjs";

assert.equal(process.argv.length, 3, "Usage: node 04-bench/automatic/exchange-corpus.mjs NEW_DIRECTORY");
const dir = resolve(process.argv[2]);
mkdirSync(dir);
const compiler = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const results = [];
for (const { file, sha256, executable } of corpus(join(dir, "programs"))) if (executable) {
  const out = "review-" + results.length;
  const review = JSON.parse(invoke(dir, compiler, ["review", join("programs", file), "--json", "--out", out]).stdout);
  assert.equal(review.status, "analyzed", file + " " + JSON.stringify(review.error ?? review.evidence.current?.diagnostics));
  const r = review.evidence.currentExchanges;
  assert.ok(!r || ["analyzed", "no-replay"].includes(r.status), file + " " + (r?.error ?? r?.status));
  const rows = r?.rows ?? [];
  const records = rows.flatMap(x => x.recordChecks ?? []);
  const observed = rows.filter(x => x.pairs || x.example);
  const fields = observed.flatMap(x => x.fields);
  const pairs = observed.flatMap(x => x.pairs ?? []);
  results.push({
    file, sha256, out, status: r?.status ?? "no rows", gaps: r?.gaps ?? [],
    counts: {
      programs: 1, candidates: Number(!!rows.length), withWrite: Number(!!observed.length),
      rows: rows.length, directOnly: rows.filter(x => x.scope === "same-decision").length,
      observed: observed.length, excluded: rows.filter(x => x.reachability === "excluded").length,
      openRows: rows.filter(x => !x.example && !x.pairs && x.reachability !== "excluded").length,
      pairs: pairs.length, fields: fields.length,
      ...Object.fromEntries(["determined", "conditional", "varies", "open"].map(k => [k, fields.filter(f => f.status === k).length])),
      omittedFields: observed.flatMap(x => x.omitted).length,
      ...Object.fromEntries(["equal", "differs", "open"].map(k => ["record_" + k, records.filter(f => f.status === k).length])),
    },
  });
  console.log(file, rows.length, observed.length, fields.length);
}
assert.equal(results.length, 22);
const totals = {};
for (const { counts } of results) for (const [k, n] of Object.entries(counts)) totals[k] = (totals[k] ?? 0) + n;
assert.equal(totals.fields, totals.determined + totals.conditional + totals.varies + totals.open);
assert.equal(totals.rows, totals.observed + totals.excluded + totals.openRows);
writeFileSync(join(dir, "results.json"), JSON.stringify({ totals, results }, null, 2) + "\n");
console.log(totals);
