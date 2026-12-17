import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { programs } from "./edits.mjs";

const here = import.meta.dirname;
const gamma = join(here, "../../compiler/bin/gamma");
const [original, ...edits] = programs(readFileSync(join(here, "original.gamma"), "utf8"));

test("the four bike transfer rewrites preserve decisions in either direction", t => {
  const dir = mkdtempSync(join(tmpdir(), "transfer-refine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const left = join(dir, "before.gamma"), right = join(dir, "app.gamma");
  let proofs = 0;
  for (const edit of edits) {
    for (const [a, b] of [[original, edit], [edit, original]]) {
      writeFileSync(left, a.source);
      writeFileSync(right, b.source);
      const r = spawnSync(gamma, ["refine", left, right, "--json"], { encoding: "utf8", timeout: 60000 });
      assert.ifError(r.error);
      const note = a.id + " → " + b.id + " " + r.stderr;
      const equivalent = edit.kind === "control";
      assert.equal(r.status, equivalent ? 0 : 2, note);
      const check = JSON.parse(r.stdout);
      assert.equal(check.enforcement, "included", note);
      assert.equal(check.status, equivalent ? "proved" : "unverified", note);
      if (check.status === "proved") {
        assert.deepEqual(check.proven, ["freshDecisionEquivalence"], note);
        const helper = {m05: "confirmation", m13: "quantity"}[edit.id];
        if (helper) {
          assert.deepEqual(check.obligations.map(x => [x.label, x.status]), [[helper, "proved"]], note);
        } else {
          const rule = {m14: "the order or negation of total comparisons", m16: "a local alias"}[edit.id];
          assert.ok(rule && check.normalizations.includes(rule), note);
          assert.deepEqual(check.obligations, [], note);
        }
        proofs++;
      }
    }
  }
  assert.equal(proofs, 8);
});
