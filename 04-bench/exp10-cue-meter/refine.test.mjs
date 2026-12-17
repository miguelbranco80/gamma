// These expectations were released after the first 47 reviews. A new
// compiler has to preserve all four rewrites and reject every false match.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compile, here } from "./build.mjs";

const gamma = join(here, "../../compiler/bin/gamma");
const { candidates } = JSON.parse(readFileSync(join(here, "sealed/answers.json")));
const edits = new Map([
  ["c0e1e4b9b71", "a minimum or maximum of evaluated integers"],
  ["c7c8ecbafda", "record fields initialized by evaluated scalar reads"],
]);

function packet(t) {
  const dir = mkdtempSync(join(tmpdir(), "cue-refine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [join(here, "trial.mjs"), "export", dir]);
  return id => join(dir, id + ".gamma");
}

test("the four equivalent edits and none of the eleven changes pass in both directions", t => {
  const file = packet(t);
  let total = 0, proved = 0;
  for (const [id, edit] of Object.entries(candidates)) {
    for (const [a, b] of [["original", id], [id, "original"]]) {
      const run = spawnSync(gamma, ["refine", file(a), file(b), "--json"],
        { encoding: "utf8", timeout: 30000 });
      assert.ifError(run.error);
      const p = JSON.parse(run.stdout);
      assert.equal(p.enforcement, "included", id);
      assert.equal(p.status === "proved", edit.intent === "equivalent", id);
      assert.equal(run.status, p.status === "proved" ? 0 : 2, id);
      total++;
      if (p.status === "proved") proved++;
      if (edits.has(id)) {
        assert.deepEqual(p.normalizations, [edits.get(id)]);
        assert.deepEqual(p.proven, ["freshDecisionEquivalence"]);
        assert.deepEqual(p.obligations, []);
      }
    }
  }
  assert.deepEqual([total, proved], [30, 8]);
});

test("even unreachable cursor arguments keep the original rejection", async t => {
  const file = packet(t), meters = [];
  for (const id of ["original", ...edits.keys()]) meters.push(await compile(file(id)));
  for (const length of [0, 1, 7999, 8000, 8001, 16000, 691200000]) {
    for (const frame of [0, 1, 7999, 8000, 8001, 15999, 691200000]) {
      const values = meters.map(m => {
        try { return m.nextSecond({ frame, length }); }
        catch (e) {
          assert.equal(e.name, "RefinementError");
          return { error: e.message };
        }
      });
      if (frame > length) assert.ok(values[0].error);
      else assert.deepEqual(values[0], { first: frame, count: Math.min(8000, length - frame) });
      for (const value of values.slice(1)) assert.deepEqual(value, values[0]);
    }
  }
});
