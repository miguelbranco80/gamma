// Keep the promise fixed while editing the implementation. Run the same
// omission on SQLite to distinguish a real issue from an abstract trace.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";

const gamma = join(import.meta.dirname, "../compiler/bin/gamma");

function app(t, folder, file, policy) {
  const dir = mkdtempSync(join(tmpdir(), "gamma policies "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(import.meta.dirname, folder);
  const source = readFileSync(join(origin, file), "utf8");
  const dependency = folder === "exp2-payout" ? "approval.gamma" : "protocol.gamma";
  copyFileSync(join(origin, dependency), join(dir, dependency));
  const input = join(dir, file);
  const rules = join(origin, policy);
  function verify(code, expected, withPolicy = true, out) {
    writeFileSync(input, code);
    const args = ["verify", input, "--json", ...(withPolicy ? ["--policy", rules] : [])];
    if (out) args.push("--out", out);
    const cli = spawnSync(gamma, args, { encoding: "utf8" });
    assert.ifError(cli.error);
    const report = JSON.parse(cli.stdout);
    assert.equal(report.status, expected, JSON.stringify(report.diagnostics));
    assert.equal(cli.status, expected === "bounded" ? 0 : 1);
    assert.equal(report.policy, withPolicy ? rules : null);
    return report;
  }
  return { source, input, rules, dir, verify };
}

function edit(text, before, after) {
  assert.equal(text.split(before).length, 2, "edit no longer applies exactly once: " + before);
  return text.replace(before, () => after);
}

for (const name of ["budget", "compliance"]) {
  test("missing " + name + " reaches the bank with one pass and a deferred approval", async t => {
    const { source, input, rules, dir, verify } = app(t, "exp2-payout", "payout.gamma", "payout.policy");
    const handle = name === "budget" ? "bh" : "ch";
    const other = name === "budget" ? "compliance" : "budget";
    const untracked = edit(source, source.split("\n").find(line => line.includes("let " + handle + " = ")), "")
      .replace(name + ": Some(" + handle + ")", name + ": None");
    const lone = verify(untracked, "counterexample", false);
    assert.equal(lone.claims.find(c => c.status === "violated").name, "Inv_requests_have_handles");

    const missing = edit(untracked, "send Checks.run_" + name + "(req, amount, timeout: 10s)", "");
    const local = verify(missing, "bounded", false);
    assert.ok(local.claims.length >= 9 && local.runtimeOnly.length >= 6);
    const caught = verify(missing, "counterexample");
    const violation = caught.claims.find(c => c.status === "violated");
    assert.equal(violation.file, rules);
    assert.equal(violation.name, "Inv_payment_needs_both_checks");
    assert.deepEqual(caught.trace.map(s => s.event), ["init", "Checks.run_" + other + "::Pass", "Approve"]);

    const binding = join(dir, "omitted.ts");
    const built = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
      { encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);
    const { payoutFlowMachine: machine } = await import(pathToFileURL(binding).href);
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "missing", nowMs: () => 700 });
    try {
      store.createInstance(machine, "p", { req: "p", amount: 200 });
      const claims = store.claimPendingOutbox("p", 700);
      assert.deepEqual(claims.map(c => c.kind), ["Checks.run_" + other]);
      const send = event => store.dispatchEvent(machine, "p", event);
      assert.ok(send({ kind: "Approve", payload: { who: "a", sig: "sig:p:a", epoch: 1 } }).accepted);
      const { kind, attemptId, claimGen } = claims[0];
      assert.ok(send({ kind: kind + "::Pass", attemptId, claimGen }).accepted);
      const requests = store.claimPendingOutbox("p", 700);
      assert.deepEqual(requests.map(r => r.kind), ["Bank.bank_payout"]);
      assert.equal(requests[0].payload.key, "payout:p");
      assert.equal(requests[0].payload.amount, 200);
    } finally { store.close(); }
  });
}

test("an implementation that rejects every payment cannot pass by avoiding the bank", t => {
  const { source, verify, rules, dir } = app(t, "exp2-payout", "payout.gamma", "payout.policy");
  const refusal = source.replace(/Ok\(token\) => \{[\s\S]+?\n        \}/, 'Ok(token) => enter Rejected("closed")');
  assert.notEqual(refusal, source);
  const out = process.env.GAMMA_REFUSAL_EVIDENCE ?? join(dir, "refusal");
  const result = verify(refusal, "unverified", true, out);
  const why = JSON.stringify(result.diagnostics);
  const log = readFileSync(join(out, "tlc.log"), "utf8");
  if (log.includes("TLC2 Version 2.19 ")) {
    assert.match(log.replaceAll("\\", "/"), /\/gamma-verify-[^/]+\/modules\/Naturals\.tla/);
  }
  assert.deepEqual(result.diagnostics.map(d => [d.code, d.file]),
    Array.from({ length: 5 }, () => ["E0814", rules]), why);
  assert.deepEqual(result.witnesses.map(w => [w.name, w.status]), [
    ["Reach_can_issue_payment", "unreachable"], ["Reach_retry_after_crash", "unreachable"],
    ["Reach_fifth_payment_request", "unreachable"], ["Reach_first_failure", "unreachable"],
    ["Reach_retry_disputed", "unreachable"],
  ], why);
});

test("the same public contract requires a grant and both published payment results", t => {
  const { source, verify } = app(t, "exp4-payments", "payout-v2.gamma", "payout.policy");
  const denial = verify(edit(source, "Denied => return Declined", 'Denied => resume "incorrect"'), "counterexample");
  assert.equal(denial.claims.find(c => c.status === "violated").name, "Inv_authorized_post");
  assert.equal(denial.trace.at(-1).event, "Approvals.check::Denied");
  const lie = edit(source, 'Legacy { status: "Paid"', 'Legacy { status: "Declined"');
  verify(lie, "bounded", false);
  const changed = verify(lie, "counterexample");
  assert.equal(changed.claims.find(c => c.status === "violated").name, "Inv_ordered_answer");
  const last = changed.trace.at(-1);
  assert.equal(last.viewVariant, "Paid");
  assert.deepEqual(last.views, { "v1.status": "Declined", "v2.status": "Paid" });
  const early = verify(edit(source, 'Current { status: "Posted"', 'Current { status: "Paid"'), "counterexample");
  assert.equal(early.trace.at(-1).views["v2.status"], "Paid");
  assert.notEqual(early.trace.at(-1).event, "Ledger.record::Recorded");
  const renamed = verify(source.replaceAll("Recording", "WaitingForReceipt"), "bounded");
  for (const w of renamed.witnesses) {
    assert.deepEqual(w.trace.at(-2).views, { "v1.status": "Pending", "v2.status": "Posted" });
    assert.deepEqual(w.trace.at(-1).views, { "v1.status": "Paid", "v2.status": "Paid" });
  }
});

test("publishing needs a present object under either private checkpoint name", t => {
  const { source, verify } = app(t, "exp5-publish", "publish.gamma", "publish.policy");
  const renamed = source.replaceAll("Committing", "AwaitingDecision");
  assert.notEqual(source, renamed);
  verify(renamed, "bounded");
  const skipped = verify(edit(renamed, "Absent => return Missing", "Absent => resume blob"), "counterexample");
  assert.equal(skipped.claims.find(c => c.status === "violated").name, "Inv_missing_answer");
  assert.deepEqual(skipped.trace.map(s => s.event), ["init", "Objects.inspect::Absent"]);
  const stale = edit(renamed, "Present(String) | Absent", "Present(String) | Stale | Absent");
  const early = verify(edit(stale, "Absent => return Missing", "Stale => resume blob\n    Absent => return Missing"), "counterexample");
  assert.equal(early.claims.find(c => c.status === "violated").name, "Inv_present_before_decision");
  assert.deepEqual(early.trace.map(s => s.event), ["init", "Objects.inspect::Stale", "Catalog.publish::Decided"]);
});

test("the owner catches both early surrender and a sixth payment", t => {
  const { source, verify, rules } = app(t, "exp2-payout", "payout.gamma", "payout.policy");
  const early = verify(edit(source, "p.attempts >= 5", "p.attempts >= 2"), "unverified");
  assert.deepEqual(early.witnesses.map(w => [w.name, w.status]), [
    ["Reach_can_issue_payment", "reached"], ["Reach_retry_after_crash", "reached"],
    ["Reach_fifth_payment_request", "unreachable"], ["Reach_first_failure", "reached"],
    ["Reach_retry_disputed", "reached"],
  ]);
  assert.deepEqual(early.diagnostics.map(d => [d.code, d.file]), [["E0814", rules]]);
  // Resetting to one now loses the distinction between initial and later errors first.
  const reset = verify(edit(source, "p.attempts + 1", "1"), "counterexample");
  assert.deepEqual(reset.claims.filter(c => c.status === "violated").map(c => [c.name, c.file]),
    [["Inv_prior_result_open", rules]]);
  const late = verify(edit(source, "p.attempts + 1", "2"), "counterexample");
  assert.deepEqual(late.claims.filter(c => c.status === "violated").map(c => [c.name, c.file]),
    [["Inv_payment_limit", rules]]);
  assert.deepEqual(late.trace.filter(step => step.event === "RetryNow").length, 5);
});
test("the publisher must report the particular decision it received", t => {
  const { source, verify } = app(t, "exp5-publish", "publish.gamma", "publish.policy");
  const reversed = edit(source, "if decision.accepted", "if !decision.accepted");
  verify(reversed, "bounded", false);
  const wrong = verify(reversed, "counterexample");
  const last = wrong.trace.at(-1);
  assert.equal(last.event, "Catalog.publish::Decided");
  assert.equal(last.replyFlag.field, "accepted");
  assert.equal(last.views["v1.status"], last.replyFlag.value ? "Conflict" : "Published");
  assert.deepEqual(last.seenFlags, [last.event + ".accepted=" + last.replyFlag.value]);
  const invented = verify(edit(source, "TimedOut => retry", "TimedOut => return Published(blob)"), "counterexample");
  assert.equal(invented.trace.at(-1).event, "Objects.inspect::TimedOut");
  assert.equal(invented.claims.find(c => c.status === "violated").name, "Inv_evidence_for_success");
  // The status proof has no observation of the revision. The independent
  // generated-client comparison in observations.test.mjs catches this.
  verify(edit(source, 'status: "Published", revision: Some(rev)', 'status: "Published", revision: Some("other")'), "bounded");
});
