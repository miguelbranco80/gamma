// Node 24, npm run build:compiler
// node 04-bench/automatic/refine-guard-matrix.mjs
// The generated programs supply an independent check on the proof result.
// Sample agreement itself is never evidence of equivalence for the compiler.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const comparisons = ["<", "<=", "==", "!=", ">=", ">"];

async function observed(file, test, helper = "") {
  writeFileSync(file, `module Filters
version 1
type Inputs { a: Int, b: Int, x: Bool, y: Bool }
${helper}
states v1 { terminal Yes terminal No }
machine Filters(r: Inputs) {
  init() => { if ${test} { enter Yes } else { enter No } }
}`);
  const { bindings: { filtersMachine: m } } = await compile(gamma, file);
  const tags = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) {
    for (const x of [false, true]) for (const y of [false, true]) {
      const args = { r: { a, b, x, y } };
      m.protocol.arguments(args);
      tags.push(m.init(args, assert.fail, 0, m.extractContext(args)).nextState.tag);
    }
  }
  return tags;
}

const counts = { pairs: 0, inputPairs: 0, proved: 0, different: 0 };
const dir = mkdtempSync(join(tmpdir(), "gamma-compound-"));
try {
  const earlier = join(dir, "inline.gamma"), later = join(dir, "helper.gamma");
  for (const op of comparisons) {
    const before = await observed(earlier, `r.a ${op} r.b || r.x == r.y`);
    for (const replacement of comparisons) for (const reversed of [false, true]) {
      for (const joiner of ["&&", "||"]) for (const flags of ["==", "!="]) {
        const numbers = reversed ? `t.b ${replacement} t.a` : `t.a ${replacement} t.b`;
        const helper = `fn allowed(t: Inputs) -> Bool { t.y ${flags} t.x ${joiner} ${numbers} }`;
        const after = await observed(later, "!allowed(r)", helper);
        const run = spawnSync(gamma, ["refine", earlier, later, "--json"], { encoding: "utf8", timeout: 20000 });
        assert.ifError(run.error);
        const report = JSON.parse(run.stdout);
        assert.equal(run.status, { proved: 0, changed: 1, unverified: 2 }[report.status]);
        const match = before.every((tag, i) => tag === after[i]);
        assert.equal(report.status === "proved", match, op + " versus " + helper);
        counts[match ? "proved" : "different"]++;
        counts.inputPairs += after.length;
        counts.pairs++;
      }
    }
  }
  assert.deepEqual(counts, { pairs: 288, inputPairs: 10368, proved: 12, different: 276 });
  console.log(JSON.stringify(counts));
} finally { rmSync(dir, { recursive: true, force: true }); }
