// Keep the previous implementation as the only reference given to Gamma.
// Labels and trace expectations are in the test harness, outside the CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compare, defaults } from "../../../compiler/bin/model/compare.mjs";

const compiler = resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const recorded = JSON.parse(readFileSync(new URL("second.json", import.meta.url)));

for (const name of ["warehouse", "conference"]) {
  const { variants } = await import("./" + name + "/variants.mjs");
  test(name + " proves every accepted rewrite in both directions and reproduces every deliberate change and fault", async t => {
    const dir = mkdtempSync(join(tmpdir(), "gamma-pair-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const files = ["a", "b"].map(n => join(dir, n + ".gamma"));
    writeFileSync(files[0], variants[0].source);
    const rows = recorded.filter(r => r.id.startsWith(name + "/"));
    assert.deepEqual(rows.map(r => r.id), variants.map(v => name + "/" + v.id));
    for (const { id, group, source } of variants) {
      const row = rows.find(r => r.id === name + "/" + id);
      const equal = group === "control";
      assert.equal(row.group, group);
      assert.equal(row.pair, equal ? "preserved" : "changed");
      writeFileSync(files[1], source);
      for (const pair of [files, files.toReversed()]) {
        const r = spawnSync(compiler, ["refine", ...pair, "--json"], { encoding: "utf8", timeout: 30000 });
        assert.ifError(r.error);
        assert.equal(r.signal, null);
        const proof = JSON.parse(r.stdout);
        assert.equal(proof.status, equal ? "proved" : "unverified", row.id + " " + r.stdout);
        assert.equal(r.status, equal ? 0 : 2, row.id);
        assert.deepEqual(proof.proven, equal ? ["freshDecisionEquivalence"] : []);
        if (equal) assert.equal(proof.enforcement, "included");
      }
      const result = await compare(compiler, files, defaults, [], { enforced: true });
      assert.equal(result.status, equal ? "sampled" : "changed", row.id + " " + result.error);
      assert.deepEqual(result.proven, []);
      if (!equal) assert.equal(result.change.replayed, true, row.id);
    }
  });
}
