// Run the same source without the keyed declaration first. An ordinary emit
// on the exact value about to close lets SQLite tell us which release occurred.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { observe, source, variants } from "./close-matrix.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

test("no statically accepted close handles a different live subject after replay, stay or entry", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-keys-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "shift.gamma");
  async function build(text) {
    writeFileSync(file, text);
    return (await compile(gamma, file)).bindings.shiftMachine;
  }
  const counts = { programs: 0, releases: 0, wrong: 0, accepted: 0, unsupported: 0 };
  for (const variant of variants()) {
    const text = source(variant);
    const outcomes = observe(await build(text.replace("closes Job(id: subject)", "closes Job")));
    const mismatch = outcomes.find(r => r.issued !== r.closed);
    counts.programs++;
    counts.releases += outcomes.length;
    if (mismatch) counts.wrong++;
    let checked;
    try { checked = await build(text); }
    catch (error) {
      assert.match(error.message, /E0211/);
      if (!mismatch) counts.unsupported++;
      continue;
    }
    counts.accepted++;
    assert.ok(!mismatch, JSON.stringify({ variant, mismatch }));
    assert.deepEqual(observe(checked), outcomes);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, { programs: 96, releases: 752, wrong: 72, accepted: 24, unsupported: 0 });
});
