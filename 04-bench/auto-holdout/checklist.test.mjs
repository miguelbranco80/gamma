// Known regressions only. The blind results remain in first.json.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { invoke } from "../automatic/bare.mjs";
import { subjects } from "./subjects.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function compare(t, id, status) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-answers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { previous, source } = subjects.find(x => x.id === id);
  writeFileSync(join(dir, "base.gamma"), previous);
  writeFileSync(join(dir, "candidate.gamma"), source);
  const p = invoke(dir, gamma, ["review", "base.gamma", "candidate.gamma", "--json"]);
  const report = JSON.parse(p.stdout);
  const automatic = name=>{
    const r=invoke(dir,gamma,["verify",name+".gamma","--automatic","--json"]);
    return JSON.parse(r.stdout);
  };
  report.evidence.current = automatic("candidate");
  report.evidence.previous = automatic("base");
  assert.equal(report.status, status, JSON.stringify([id, report.error, report.changes]));
  assert.equal(p.status, status === "preserved" ? 0 : 1);
  return report;
}

test("two anonymous reads must receive two confirmations on the unchanged success path", t => {
  const { evidence: e } = compare(t, "checklist/unchanged", "preserved");
  const a = e.current.automatic;
  assert.equal(a.operations[0].maxPending, 2);
  assert.equal(a.requests[0].maxSends, 2);
  assert.deepEqual(a.history.find(h => h.name === "Cleared").minimumHandled, { "Catalog.exists::Listed": 2 });
  assert.equal(e.proof.status, "proved");

  const early = compare(t, "checklist/accept-one", "changed");
  const count = m=>early.evidence[m].automatic.history.find(h=>h.name==="Cleared").minimumHandled;
  assert.deepEqual([count("previous"),count("current")],[{"Catalog.exists::Listed":2},{"Catalog.exists::Listed":1}]);
  assert.equal(early.evidence.search.change.replayed, true);
  assert.equal(early.evidence.search.change.before.attemptId, 2);
  assert.deepEqual(early.evidence.search.change.after, { absent: true });
});

test("the second read can be cancelled by accident, its saved count survives", t => {
  const { evidence: { current } } = compare(t, "checklist/cancel-other", "changed");
  assert.equal(current.diagnostics[0].code, "E0807");
  assert.deepEqual(current.trace.map(x => x.state), ["Checking", "Checking"]);
  assert.deepEqual(current.trace.map(x => x.savedBooleans.value), [false, true]);
  assert.equal(current.trace.at(-1).event, "Catalog.exists::Listed");
});

test("a reversed queue changes the first command and an impossible branch cannot stall the printer", t => {
  const queue = compare(t, "checklist/reverse-order", "changed");
  assert.equal(queue.evidence.proof.status, "unverified");
  assert.equal(queue.evidence.search.change.path, "pending[0].payload.ref");
  const badge = compare(t, "badge/unreachable-stall", "preserved");
  assert.deepEqual(badge.evidence.current.inputCoverage.openGuards, []);
  assert.equal(badge.evidence.current.status, "analyzed");
});
