import { test } from "node:test";
import assert from "node:assert/strict";
import { modelCoverage, renderSummary } from "./evidence.mjs";

test("CI requires the named claims in the evidence it publishes", () => {
  const program = { name: "Probe", file: "probe.gamma", required: ["Inv_safe"], rules: { destination: "Store.save" } };
  const report = { schema: 1, status: "bounded", file: program.file, distinctStates: 12,
    runtimeOnly: [{ name: "destination", target: "Store.save", line: 7 }],
    claims: [{ name: "Inv_safe", line: 8, status: "bounded" }], diagnostics: [],
    assumptions: [], weakFairness: ["timer"], limitations: ["single"], bounds: { instances: 1, maxDeferred: 2 } };
  const good = modelCoverage(program, report);
  assert.equal(good.ok, true);
  assert.match(renderSummary([good]), /\| Probe \| 12 \| 1 \| 0 \| 1 \|/);
  for (const patch of [
    { file: "other.gamma" }, { status: "unverified" }, { distinctStates: 0 },
    { runtimeOnly: [] }, { runtimeOnly: [{ name: "destination", target: "Other.save", line: 7 }] },
    { claims: [] }, { claims: report.claims.concat(report.claims) }, { limitations: [] },
    { claims: [{ ...report.claims[0], status: "unverified" }] },
    { bounds: { instances: 1, maxDeferred: 1 } }, { diagnostics: [{}] },
  ]) {
    const broken = modelCoverage(program, { ...report, ...patch });
    assert.equal(broken.ok, false);
    const text = renderSummary([broken]);
    assert.match(text, /Failed.*Evidence Probe/);
    assert.doesNotMatch(text, /\| Probe \|/);
  }
});
