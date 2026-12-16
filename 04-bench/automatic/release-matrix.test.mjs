// Compare a source-only assessment with an independently observed close.
// Keep graph support separate. Overlapping calls can block the control
// model. Independently, ignoring the final timeout can leave Last stuck.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { releaseWitnesses } from "../../compiler/bin/model/release-witness.mjs";
import { invoke } from "./bare.mjs";
import { observe, source, variants } from "./close-matrix.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function confirm(witness, outcomes) {
  const inputs = witness.trace.slice(1, -1).map(t => t.event);
  const schedule = inputs.map(e => ({ Open: "O", Flip: "F" })[e.kind]).join("");
  assert.equal(schedule.length, inputs.length);
  const actual = outcomes.find(row => row.schedule === schedule && row.attemptId === witness.attemptId);
  assert.ok(actual, JSON.stringify({ schedule, witness }));
  const { first, second } = inputs.find(e => e.kind === "Open").payload;
  const value = { A: first, B: second };
  assert.notEqual(witness.issued, witness.closed);
  assert.equal(witness.issued, value[actual.issued]);
  assert.equal(witness.closed, value[actual.closed]);
}

test("unkeyed comparisons reproduce the job, request and order observed in SQLite", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-matrix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "shift.gamma");
  const counts = { programs: 0, releases: 0, risks: 0, witnesses: 0, control: {} };
  for (const variant of variants()) {
    const observed = source(variant).replace("closes Job(id: subject)", "closes Job");
    const bare = observed.replace("emit release(id: String)", "").replace("emit Jobs.release(h.id)", "");
    assert.doesNotMatch(bare, /\bemit\b|closes Job\(/);
    writeFileSync(file, bare);
    const report = JSON.parse(invoke(dir, gamma, ["verify", file, "--automatic", "--json"]).stdout);
    const [release] = report.requestSources.releases;
    const result = await releaseWitnesses(gamma, file, report);
    // Only the oracle sees the identifier emitted immediately before close.
    writeFileSync(file, observed);
    const outcomes = observe((await compile(gamma, file)).bindings.shiftMachine);
    const different = outcomes.some(row => row.issued !== row.closed);
    const key = [report.status, ...report.diagnostics.map(d => d.code)].join(" ");
    const overlap = variant.move === "stay" && variant.retry !== null;
    assert.equal(key, overlap ? "unverified E0804" : "counterexample E0807", JSON.stringify(variant));
    if (!overlap) {
      assert.equal(report.trace.at(-1).state, "Last");
      assert.equal(report.trace.at(-1).event, "Jobs.drain::TimedOut");
    }
    const group = counts.control[key] ??= { matching: 0, different: 0 };
    group[different ? "different" : "matching"]++;
    counts.programs++;
    counts.releases += outcomes.length;
    counts.risks += release.risks.length;
    counts.witnesses += result.witnesses.length;
    const info = JSON.stringify({ variant, release, result });
    assert.equal(release.links.length, Number(!different), info);
    assert.equal(release.risks.length, Number(different), info);
    assert.equal(result.witnesses.length, Number(different), info);
    assert.equal(result.uncovered.length, 0, info);
    if (different) confirm(result.witnesses[0], outcomes);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, { programs: 96, releases: 752, risks: 72, witnesses: 72,
    control: { "counterexample E0807": { matching: 20, different: 44 }, "unverified E0804": { matching: 4, different: 28 } } });
});
