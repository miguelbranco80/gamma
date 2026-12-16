import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { invoke } from "./bare.mjs";
import { inspect, gamma, stale, reissued, twins } from "./ownership-cases.mjs";

test("review separates a checked ID from a handle held since issue, including in the saved brief", t => {
  for (const source of [stale, reissued]) {
    const { dir, file } = inspect(t, source);
    const run = invoke(dir, gamma, ["review", file, "--brief", "--out", "review"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const report = JSON.parse(readFileSync(join(dir, "review/report.json")));
    assert.equal(run.stdout, brief(report, "review") + "\n");
    assert.equal(report.status, "analyzed");
    const result = report.evidence.ownership;
    assert.equal(result.status, "sampled");
    assert.equal(result.digest, report.evidence.currentExecutions.program.digest);
    if (source === stale) {
      assert.match(run.stdout, /Desk.finish.right::Done #2 closed a Lease built after the request was queued. The declared key matched/);
      assert.doesNotMatch(run.stdout, /each closed handle was already held/);
      const full = invoke(dir, gamma, ["review", file]);
      assert.equal(full.status, 0, full.stdout);
      assert.match(full.stdout, /SQLite · .*#2 closed a Lease built during Desk.finish.left::Done.*#1 had already closed an equal Lease/);
      assert.match(full.stdout, /Rebuilding a handle can be intentional/);
    } else {
      assert.match(run.stdout, /each closed handle was already held.*SQLite exercised every close site/);
      assert.doesNotMatch(run.stdout, /closed a Lease built after/);
      delete result.sites[1].sample;
      assert.doesNotMatch(brief(report), /each closed handle was already held/);
    }
  }
});

test("the brief and full review name both original slots for a single reply", t => {
  const { dir, file } = inspect(t, twins);
  const run = invoke(dir, gamma, ["review", file, "--brief", "--out", "review"]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(readFileSync(join(dir, "review/report.json")));
  assert.equal(report.status, "analyzed");
  const choice = report.evidence.ownership.choice;
  assert.equal(choice.status, "replayed");
  assert.equal(run.stdout, brief(report, "review") + "\n");
  assert.match(run.stdout, /same Rack.clear::Cleared for #1 closed the Ticket originally in Busy.left or Busy.right. Both had identical fields/);
  const full = invoke(dir, gamma, ["review", file]);
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /Same claim and simulated reply · no intervening input → Busy.left · Switch → Busy.right/);
  delete choice.witness;
  assert.doesNotMatch(brief(report), /Busy.left or Busy.right/);
});
