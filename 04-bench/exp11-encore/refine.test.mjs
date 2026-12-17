// The station key labels behavior after review. The compiler receives
// only the two anonymous programs, with executable enforcement enabled.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const gamma = join(here, "../../compiler/bin/gamma");

test("the three station rewrites are equivalent in both directions", t => {
  const tmp = mkdtempSync(join(tmpdir(), "encore-refine-"));
  t.after(() => rmSync(tmp, { recursive:true, force:true }));
  execFileSync(process.execPath, [join(here, "trial.mjs"), "export", tmp]);
  const file = id => join(tmp, "sources", id + ".gamma");
  const same = new Set(["m04","m09","m13"]);
  let proofs = 0;
  for (let i = 1; i <= 16; i++) {
    const id = "m" + String(i).padStart(2, "0");
    for (const [a,b] of [["original",id],[id,"original"]]) {
      const r = spawnSync(gamma, ["refine", file(a), file(b), "--json"], { encoding:"utf8", timeout:60000 });
      assert.ifError(r.error);
      const note = a + " → " + b + " " + r.stderr;
      assert.equal(r.status, same.has(id) ? 0 : 2, note);
      const p = JSON.parse(r.stdout);
      assert.equal(p.enforcement, "included", note);
      assert.equal(p.status, same.has(id) ? "proved" : "unverified", note);
      if (p.status === "proved") {
        proofs++;
        assert.ok(p.obligations.length && p.obligations.every(x => x.status === "proved"), note);
      }
    }
  }
  assert.equal(proofs, 6);
});
