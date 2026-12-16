import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderSummary } from "./evidence.mjs";
import { groups, selection, runGroups, partialSummary } from "./verify-groups.mjs";

test("the hosted groups cover the local run once, including a late failure", async () => {
  const workflow = readFileSync(new URL("../.github/workflows/verify.yml", import.meta.url), "utf8");
  const hosted = workflow.match(/^ +group: \[([^\]]+)\]$/m)[1].split(",").map(s => s.trim());
  assert.deepEqual(hosted, groups);
  assert.match(workflow, /fail-fast: false/);
  assert.ok(workflow.includes("run: npm run verify -- --group ${{ matrix.group }}\n"));
  assert.ok(workflow.includes("name: gamma-verification-${{ matrix.group }}\n"));
  assert.match(workflow, /verify:\n +if: always\(\)\n +needs: checks/);
  assert.ok(workflow.includes("RESULT: ${{ needs.checks.result }}\n"));
  assert.ok(workflow.includes('run: test "$RESULT" = success'));
  const seen = [];
  const checks = Object.fromEntries(groups.map(k => [k, async () => seen.push(k)]));
  for (const k of hosted) await runGroups(checks, selection(["--group", k]));
  const scheduled = seen.splice(0);
  await runGroups(checks, selection([]));
  assert.deepEqual(seen, scheduled);
  assert.deepEqual(seen, ["programs", "analysis", "recovery"]);
  await assert.rejects(runGroups({ ...checks, recovery: undefined }, selection([])));
  await assert.rejects(runGroups({ ...checks, extra: () => {} }, selection([])));
  checks.recovery = async () => { throw Error("missing proof"); };
  await assert.rejects(runGroups(checks, selection([])), /missing proof/);
  await assert.rejects(runGroups(checks, selection(["--group","recovery"])), /missing proof/);
});

test("unknown or multiple group names cannot silently drop checks", () => {
  for (const args of [["all"], ["--group"], ["--group", "other"], ["--group", "analysis", "recovery"]])
    assert.throws(() => selection(args));
});

test("a partial run always names the missing groups, even when every check passed", () => {
  for (const group of groups) for (const ok of [true, false]) {
    const summary = partialSummary(group, [{ name: "Example", ok }], renderSummary);
    assert.ok(summary.includes(group + " only"));
    assert.ok(summary.includes(groups.filter(g => g !== group).join(" and ")));
    assert.ok(summary.includes("Example"));
    assert.ok(summary.includes(ok ? "**Passed**" : "**Failed**"));
    assert.equal(summary.includes("Single-machine TLC checks"), group === "programs");
  }
});
