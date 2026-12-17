// Mutate each individual public answer from a completed bounds/corpus.mjs
// run. Preserve its model, source program and neighboring answers. Where
// another source exists in the same case, substitute it for the real copy.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";

assert.equal(process.argv.length, 3, "usage: node public-audit.mjs CORPUS_DIRECTORY");
const gamma = process.env.GAMMA ?? resolve(import.meta.dirname, "../../compiler/bin/gamma");
const root = resolve(process.argv[2]);
const json = path => JSON.parse(readFileSync(path));
const totals = { programs: 0, paths: 0, snapshots: 0, values: 0, projected: 0, open: 0,
  modeledOnly: 0, tested: 0, rejected: 0, copyRows: 0, sampledRows: 0, copies: 0, substitutions: 0,
  literalRows: 0, literalChecks: 0, changedLiterals: 0 };
for (const { file, archive } of json(join(root, "report.json")).rows) {
  const src = join(root, archive);
  const { publicCoverage: coverage, explored, status } = json(join(src, "executions.json"));
  assert.equal(status, "sampled");
  if (!coverage) continue;
  const g = graph(readArchive(src));
  totals.programs++;
  totals.paths += coverage.paths.length;
  totals.snapshots += explored.publicAnswers?.snapshots ?? 0;
  totals.values += explored.publicAnswers?.values ?? 0;
  totals.open += coverage.open.reduce((sum, r) => sum + r.states.length, 0);
  totals.modeledOnly += coverage.modeledOnly.length;
  const temp = mkdtempSync(join(tmpdir(), "gamma-public-values-"));
  try {
    cpSync(src, temp, { recursive: true });
    const path = join(temp, "report.json"), record = json(path);
    for (const [name, row] of Object.entries(record.projection.views)) {
      totals.projected += Object.keys(row).length;
      for (const [state, predicted] of Object.entries(row)) {
        const map = typeof predicted === "object" ? predicted : { [state]: predicted };
        for (const [key, value] of Object.entries(map)) {
          const variant = typeof predicted === "object" ? key : undefined;
          if (!g.vertices.some(v => !v.replay && v.tag === state && (!variant || v.variant === variant))) continue;
          const field = variant ? predicted : row;
          field[key] = typeof value === "boolean" ? !value : value + "!";
          writeFileSync(path, JSON.stringify(record));
          field[key] = value;
          totals.tested++;
          const run = await crosscheck(gamma, join(root, file), temp);
          assert.equal(run.status, "disagreement", JSON.stringify({ file, state, name, key, error: run.error }));
          assert.equal(run.disagreement.check, "view");
          assert.ok(run.disagreement.replayed);
          totals.rejected++;
        }
      }
    }
    const literals = record.projection.viewConstants;
    totals.literalRows += literals.length;
    totals.literalChecks += explored.viewConstants?.comparisons ?? 0;
    for (const [i, row] of literals.entries()) {
      if (!explored.viewConstants?.byRow[i]) continue;
      const original = row.value;
      row.value = typeof original === "boolean" ? !original :
        typeof original === "string" ? original + "!" : original === 0 ? 1 : 0;
      writeFileSync(path, JSON.stringify(record));
      row.value = original;
      const r = await crosscheck(gamma, join(root, file), temp);
      assert.equal(r.status, "disagreement", JSON.stringify({ file, row, error: r.error }));
      assert.equal(r.disagreement.check, "view-literal");
      assert.equal(r.disagreement.field, ["views", row.view, ...row.to].join("."));
      assert.ok(r.disagreement.replayed);
      totals.changedLiterals++;
    }
    const copies = record.projection.viewCopies;
    totals.copyRows += copies.length;
    totals.sampledRows += explored.viewCopies?.byRow.filter(n => n > 0).length ?? 0;
    totals.copies += explored.viewCopies?.comparisons ?? 0;
    for (const row of copies) {
      const other = copies.find(c => c.state === row.state && c.variant === row.variant &&
        JSON.stringify(c.from) !== JSON.stringify(row.from));
      if (!other) continue;
      const original = row.from;
      row.from = other.from;
      writeFileSync(path, JSON.stringify(record));
      row.from = original;
      const r = await crosscheck(gamma, join(root, file), temp);
      assert.equal(r.status, "disagreement", JSON.stringify({ file, row, other, error: r.error }));
      assert.equal(r.disagreement.check, "view-copy");
      assert.ok(r.disagreement.replayed);
      totals.substitutions++;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
assert.ok(totals.tested > 0);
console.log(JSON.stringify(totals));
