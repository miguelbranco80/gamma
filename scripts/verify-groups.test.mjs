import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderSummary } from "./evidence.mjs";
import { groups, selection, runGroups, partialSummary, testArguments } from "./verify-groups.mjs";
import { coreChecks } from "./core-checks.mjs";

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
  assert.deepEqual(seen, ["models", "applications", "inference", "reviews", "recovery"]);
  const bundled = ["programs","analysis","recovery"].flatMap(k => selection(["--group",k]));
  assert.deepEqual(bundled,scheduled);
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
  for (const group of [...groups,"programs","analysis"]) for (const ok of [true, false]) {
    const summary = partialSummary(group, [{ name: "Example", ok }], renderSummary);
    assert.ok(summary.includes(group + " only"));
    const selected=selection(["--group",group]);
    const missing=summary.split("\n").find(s=>s.startsWith("A complete run"));
    for (const name of groups) assert.equal(missing.includes(name),!selected.includes(name));
    assert.ok(summary.includes("Example"));
    assert.ok(summary.includes(ok ? "**Passed**" : "**Failed**"));
    assert.equal(summary.includes("Single-machine TLC checks"), selected.includes("models"));
  }
});

test("combined local commands retain their old scope and report failure in either part", async () => {
  for (const [name,members] of [
    ["programs",["models","applications"]],
    ["analysis",["inference","reviews"]]
  ]) {
    const selected=selection(["--group",name]);
    assert.deepEqual(selected,members);
    for (const failed of members) {
      const checks=Object.fromEntries(groups.map(k=>[k,async()=>{
        if (k===failed) throw Error("missing evidence in "+k);
      }]));
      await assert.rejects(runGroups(checks,selected),new RegExp("missing evidence in "+failed));
    }
  }
});

test("direct Node test groups keep all files and bound simultaneous solvers", () => {
  const files = ["z.test.mjs", "a.test.mjs", "tree/b.test.mjs"];
  for (const [cores, count] of [[1,1],[2,1],[4,3],[5,4],[14,4],[64,4]]) {
    const command = ["--test", ...files];
    const next = testArguments(command, cores);
    assert.deepEqual(next, ["--test", "--test-concurrency=" + count, ...files]);
    assert.deepEqual(testArguments(next, cores), next);
    assert.deepEqual(command, ["--test", ...files]);
  }
  for (const args of [["app.mjs","--test"],["--test","--test-concurrency","1",...files]])
    assert.deepEqual(testArguments(args, 14), args);
});

test("the release gate independently pins command maxima on both sides of a local call",()=>{
  const calls = [];
  coreChecks((name,command,...args)=>{ calls.push(args); return true; },"gamma","evidence");
  assert.equal(calls.length,6);
  for (const [i,expected] of [
    [0,["peak/Bank.bank_payout/5","calls/Bank.bank_payout/5","settlements/Bank.bank_payout/5",
      "settlements/Bank.bank_lookup/5","issue/Bank.bank_payout/repeat","issue/Bank.bank_payout/sent.key",
      "issue/Bank.bank_payout/sent.amount","send/Bank.bank_payout/authorized_payment"]],
    [2,["peak/Storage.write/1","peer/peak/Ledger.record/1","peer/peak/Bank.post/1","joint/flush","joint/Live_resolve_post",
      "calls/Storage.write/1","settlements/Storage.write/1","peer/calls/Bank.post/1","peer/settlements/Bank.post/1",
      "ticket/Storage.watch/repeat","ticket/Storage.watch/sent.batch",
      "ticket/Storage.watch/sent.item.posting","ticket/Storage.watch/sent.item.payment.operation"]]
  ]) {
    const run = calls[i], check = calls[i+1];
    assert.equal(run.includes("--joint"),i === 2);
    assert.ok(!run.some(arg=>arg.startsWith("joint/service/")));
    assert.ok(!run.includes("calls/Bank.bank_lookup/5"));
    for (const flag of ["--core","--temporal","--lean"]) assert.ok(run.includes(flag));
    for (const claim of expected) assert.equal(run[run.indexOf(claim)-1],"--require");
    assert.equal(run.at(-2),"--out");
    assert.equal(check.at(-2),"--recheck");
    assert.equal(check.at(-1),run.at(-1));
    assert.deepEqual(check.slice(0,-2),run.slice(0,-2));
  }
  const [earlier,again] = calls.slice(4);
  assert.deepEqual(earlier.slice(0,7),["verify","04-bench/exp4-payments/payout-v2.gamma","--core",
    "--peer","04-bench/exp4-payments/writer.gamma","--upgrade-from","04-bench/exp4-payments/payout.gamma"]);
  for (const q of ["schema","frames","decisions","acceptance","continuation","partial"])
    assert.equal(earlier[earlier.indexOf("upgrade/"+q)-1],"--require");
  assert.equal(earlier.at(-2),"--out");
  assert.deepEqual(again,[...earlier.slice(0,-2),"--recheck",earlier.at(-1)]);
  const failures = [];
  coreChecks((name,command,...args)=>{ failures.push(args.at(-2)); return false; },"gamma","evidence");
  assert.deepEqual(failures,["--out","--out","--out"]);
});
