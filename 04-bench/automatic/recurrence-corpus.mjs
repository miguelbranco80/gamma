// Reproduce all graph findings without example files. Rebuild each hit
// from the original source too, so the actual runtime rules are active.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { replayLoop } from "../../compiler/bin/model/recurrence.mjs";
import { corpus, invoke } from "./bare.mjs";

assert.equal(process.argv.length, 3, "usage: node recurrence-corpus.mjs NEW_DIR");
const out = resolve(process.argv[2]);
const root = resolve(process.env.GAMMA_CORPUS ?? join(import.meta.dirname, "../.."));
const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const expected = new Map([
  ["exp4-payments/payout", ["Bank.lookup::NotFound"]],
  ["exp4-payments/payout-v2", ["Bank.lookup::NotFound"]],
  ["exp4-payments/writer", ["Storage.watch::Confirmed"]],
  ["exp5-publish/indexer", ["Repository.current::Head", "Repository.apply::Moved"]],
  ["exp6-first-use/files/main", ["Vault.inspect::Unavailable"]],
  ["exp6-first-use/print/main", ["Spool.inspect::Empty"]],
].map(([name, events]) => ["04-bench/" + name + ".gamma", events]));
const rows = [];
for (const { file, sha256 } of corpus(out).filter(e => e.executable)) {
  const result = invoke(out, gamma, ["verify", file, "--automatic", "--json"]);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "analyzed", file);
  assert.equal(report.automatic.omittedContractItems, 0, file);
  const progress = report.automatic.conditionalProgress;
  assert.equal(!!progress.activeLoopWithBoth, expected.has(file), file);
  const bare = await replayLoop(gamma, join(out, file), report);
  const row = { file, sha256, route: !!progress.activeLoopWithBoth };
  if (row.route) {
    // Reuse only the abstract labels. No contract or input is copied into
    // the stripped run, and the original run must find its own inputs.
    const original = await replayLoop(gamma, join(root, file), report);
    for (const [mode, hit] of Object.entries({ bare, original })) {
      assert.equal(hit.status, "replayed", file + " " + mode + " " + hit.reason);
      const events = hit.trace.slice(hit.start + 1).map(t => t.event);
      assert.deepEqual([...new Set(events)], expected.get(file), file);
      const [a, b, c] = hit.boundaries;
      assert.equal(a.digest, b.digest);
      assert.equal(b.digest, c.digest);
      assert.equal(c.attemptId - a.attemptId, events.length);
      assert.equal(hit.iteration.status,"proved",file + " " + mode + " " + hit.iteration.reason);
      assert.deepEqual(events.slice(0,hit.period),hit.iteration.edges.map(e => e.event));
      row[mode] = hit;
    }
    assert.ok(bare.programs.every(p => p.enforcements === 0));
    assert.ok(original.programs.some(p => p.enforcements > 0));
  } else assert.equal(bare, undefined);
  rows.push(row);
  console.log(file, row.route ? "replayed twice, decision cycle proved in each build" : "no abstract candidate");
}
assert.equal(rows.length, 22);
assert.equal(rows.filter(row => row.route).length, 6);
writeFileSync(join(out, "recurrence.json"), JSON.stringify(rows, null, 2) + "\n");
