// Compare original implementations, with no sidecars or author assertions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { stripped } from "./bare.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { printReview } from "../../compiler/bin/model/review-text.mjs";

function render(report) {
  const previous = console.log, lines = [];
  try {
    console.log = (...xs) => lines.push(xs.join(" "));
    printReview(report);
    return lines.join("\n");
  } finally { console.log = previous; }
}

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const intro = stripped("04-bench/exp2-payout/intro/payout.gamma");
const flow = stripped("04-bench/exp2-payout/payout.gamma");
const order = stripped("04-bench/exp4-payments/payout-v2.gamma");

function trial(t, original, candidate, flags = [], equivalent = false) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ["original.gamma"];
  writeFileSync(join(dir, files[0]), original);
  if (candidate !== undefined) {
    files.push("candidate.gamma");
    writeFileSync(join(dir, files[1]), candidate);
  }
  writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  writeFileSync(join(dir, "protocol.gamma"), stripped("04-bench/exp4-payments/protocol.gamma"));
  const run = more => {
    const p = spawnSync(gamma, ["review", ...files, ...more], { cwd: dir, encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
    assert.ifError(p.error);
    assert.equal(p.signal, null);
    return p;
  };
  const result = run(["--json", ...flags]);
  const r = JSON.parse(result.stdout);
  assert.equal(result.status, { analyzed: 0, preserved: 0, invalid: 1, changed: 1, review: 1, failed: 1, incompatible: 1, unverified: 2 }[r.status],
    result.stderr + (r.error ?? ""));
  if (!equivalent && candidate !== undefined && candidate !== original) assert.notEqual(r.status, "preserved", r.error);
  return { r, dir, run, e: r.evidence, facts: kind => r.changes.filter(f => f.kind === kind) };
}

test("inspection can show a loop and records evidence without touching an existing folder", t => {
  const looping = intro.replace("enter NeedsReview", "send Bank.lookup(id, timeout: 5s) stay Checking");
  const { r, dir, run, e } = trial(t, looping, undefined, ["--out","audit","--recover"]);
  assert.equal(r.status, "analyzed", r.error);
  assert.ok(e.current.automatic.fairActiveLoopWithoutNewCallers);
  assert.equal(e.currentExecutions.status, "sampled");
  assert.ok(e.currentExecutions.explored.decisions > 0);
  assert.equal(e.recovery.status, "sampled");
  assert.ok(e.recovery.crashes > 0);
  const path = join(dir, "audit", "report.json");
  assert.deepEqual(JSON.parse(readFileSync(path)), r);
  const stopped = run(["--json", "--out", "audit"]);
  assert.equal(stopped.status, 2);
  assert.deepEqual(JSON.parse(readFileSync(path)), r);
  const text = run([]).stdout;
  assert.match(text, /Bank.pay\s+queued ≤1/);
  assert.match(text, /Business requirements/);
});

test("no difference alerts for identical fresh starts", t => {
  const { r, e } = trial(t, flow, flow);
  assert.deepEqual(r.changes, []);
  assert.equal(r.status, "preserved", r.error);
  assert.equal(e.proof.status, "proved");
  assert.equal(e.compatibility.status, "compatible");
  assert.ok(!e.search);
  const text = render(r);
  assert.match(text, /^PRESERVED.*\n[^]*Proved equal fresh decisions[^]*Within the candidate alone/);
  assert.doesNotMatch(text, /100 → 1|Two runs with the same Approve|Order matters at/);
  assert.ok(e.currentExecutions.authorityPairs.pairs.some(p => p.event === "Approve"));
  const counts = structuredClone(r);
  counts.evidence.writeOutcomes = { callers:[{}], answers:[] };
  counts.evidence.reopenedReceipts = { samples:[{difference:true}] };
  assert.match(render(counts),/1 example of a caller retiring a request, .*1 receipt difference after reopening/);
  counts.evidence.writeOutcomes.callers.push({});
  counts.evidence.reopenedReceipts.samples.push({difference:true});
  assert.match(render(counts),/2 examples of callers retiring requests, .*2 receipt differences after reopening/);
});

test("a caller can lose a prerequisite before a write", t => {
  const program = `module File
version 1
event { Unlock Submit }
external Disk { send append(timeout: Duration) -> Ok | TimedOut | UncertainCrash }
states v1 { Closed Open Saving terminal Done }
machine File() uses Disk {
  init() => enter Closed
  state Closed {
    ignore Submit
    on Unlock => enter Open
  }
  state Open {
    ignore Unlock
    on Submit => { send Disk.append(timeout: 5s) enter Saving }
  }
  state Saving {
    ignore Unlock, Submit
    on Disk.append::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}`;
  const { r, e, facts } = trial(t, program, program.replace("ignore Submit","on Submit => enter Open"));
  assert.equal(r.status, "changed", r.error);
  assert.deepEqual(facts("missing-handler").find(f => f.subject === "request Disk.append").events, ["Unlock"]);
  assert.ok(e.search.change.replayed);
});

test("read new retry and deadline facts even when sampling falls short", t => {
  const changed = flow.replace("p.attempts + 1", "1").replace("now + 6d", "now + 8d")
    .replace("amount, p.key, timeout:", 'amount, p.key + ":extra", timeout:');
  const { r, facts } = trial(t, flow, changed);
  assert.ok(["changed", "review"].includes(r.status), r.error ?? r.status);
  const bank = kind => facts(kind).find(f => f.subject === "Bank.bank_payout");
  assert.equal(bank("send-limit").from, 5);
  assert.equal(bank("send-limit").to, null);
  assert.equal(bank("request-bound").from, 5);
  const text = render(r);
  assert.match(text, /Bank.bank_payout · Lost proof of at most 5 requests per instance/);
  assert.ok(text.indexOf("Lost proof") < text.indexOf("Within the candidate alone"));
  assert.equal(bank("payload-limit").from, 1);
  assert.equal(bank("payload-limit").to, 2);
  assert.equal(bank("cutoff").to.firstOffsetMs, 8 * 86400000);
  assert.ok(facts("source").some(f => f.subject === "Bank.bank_payout.key"));
});

test("show a changed payment field, dropped permit source, and lost agreement", t => {
  const { r, facts } = trial(t, order, order.replace("payment(operation, payee, currency, gross), authorization",
    "payment(payee, operation, currency, gross), payee"));
  assert.equal(r.status, "changed", r.error);
  const fields = facts("source").map(f => f.subject);
  assert.ok(fields.includes("Bank.post.order.operation"));
  assert.ok(fields.includes("Bank.post.permit"));
  assert.ok(facts("agreement").some(f => f.fields.includes("Bank.post.order")));
});

test("a rare change of destination and an overflow in the same edit both need an execution", t => {
  const edit = original => original.replace("send Bank.pay(id, cents, timeout: 5s)",
    'let account = if cents * 2 == 24690 { "another" } else { id }\n    send Bank.pay(account, cents, timeout: 5s)');
  const { r, e } = trial(t, intro, edit(intro));
  assert.equal(r.status, "failed", e.proof.error ?? r.error);
  assert.equal(e.proof.status, "changed");
  assert.equal(e.proof.change.input.init.cents, 12345);
  assert.equal(e.proof.change.replayed, true);
  const f = e.currentExpressions.firstFailure;
  assert.equal(f.name, "ArithmeticError");
  assert.equal(f.replayed, true);
  assert.ok(f.trace[0].init.cents > Number.MAX_SAFE_INTEGER / 2);
  assert.match(brief(r),/Candidate · SQLite with guards · init/);
  assert.match(brief(r),/Search started at line/);

  const bounded = intro.replace("where self > 0", "where self > 0 && self <= 1000000");
  const safe = trial(t, bounded, edit(bounded));
  assert.equal(safe.r.status, "changed", safe.e.proof.error ?? safe.r.error);
  assert.equal(safe.e.proof.change.input.init.cents, 12345);
  assert.equal(safe.e.proof.change.replayed, true);
  assert.equal(safe.e.currentExpressions, undefined);
});

test("a lost cancellation subject is reported without a key declaration", t => {
  const original = stripped("04-bench/exp1-scheduler/scheduler.gamma").replaceAll("closes ChildHandle(child_id)", "closes ChildHandle");
  const { facts } = trial(t, original, original.replace("cancel_child(task_id, r.child.child_id", "cancel_child(task_id, task_id"));
  assert.ok(facts("job-id").some(f => f.subject === "ChildRuntime.cancel_child::Drained"));
});

test("the search cannot make an inverted executable rule pass", t => {
  const guarded = intro + '\ncontract { enforce amount on Bank.pay(dest, n) => n == cents }\n';
  const { r, e } = trial(t, guarded, guarded.replace("n == cents", "n != cents"));
  assert.equal(e.proof.status, "unverified", r.error);
  assert.match(e.proof.error, /enforcement/);
  assert.equal(e.search.enforcement, "included");
  assert.equal(e.search.change.path, "enforcement");
  assert.equal(e.search.change.replayed, true);
  assert.equal(r.status, "changed");
});

test("invalid candidates stop at the diagnostic, incompatible releases stay blocked", t => {
  const bad = trial(t, intro, intro.replace("send Bank.pay(id,", "send Bank.pay(true,"));
  assert.equal(bad.r.status, "invalid");
  assert.ok(bad.e.compatibility.diagnostics.some(d => d.code === "E0110"));
  const renamed = trial(t, intro, intro.replaceAll("Posted", "Settled"));
  assert.equal(renamed.r.status, "incompatible", renamed.r.error);
  assert.ok(renamed.e.compatibility.diagnostics.some(d => d.code === "E0412"));
});

test("an equal scalar rewrite keeps the proof and still records changed source expressions", t => {
  const { r, e, facts } = trial(t, order, order.replace("gross / 100", "gross / 10 / 10"), [], true);
  assert.equal(r.status, "preserved", e.proof?.error ?? r.error);
  assert.equal(e.proof.obligations.find(x => x.label === "fee").status, "proved");
  assert.ok(facts("source").some(f => f.subject === "Bank.post.order.fee"));
});

test("a replayed difference on an old checkpoint blocks the fresh proof", t => {
  const base = `module Jobs
version 1
event { Take }
states v1 { Waiting { a: String, b: String } terminal Done(String) }
machine Jobs(job: String, owner: String) {
  init() => enter Waiting { a: job, b: owner }
  state Waiting(s) { on Take => enter Done(s.a) }
}`;
  const next = base.replace("version 1", "version 2").replace(/states v1 .+/, line =>
    [line, line.replace("v1", "v2"), "migrate v1 -> v2 { Waiting(s) => Waiting { a: s.b, b: s.a } Done(r) => Done(r) }"].join("\n"));
  const { r, e, run } = trial(t, base, next);
  assert.equal(e.compatibility.status, "compatible");
  assert.equal(e.proof.status, "proved");
  assert.equal(r.status, "changed", e.upgrade?.error ?? r.error);
  assert.equal(e.upgrade.change.replayed, true);
  assert.match(run([]).stdout, /upgrade → Take/);
});

test("review identifies the common order and the precise source of the permit", t => {
  const { r, run } = trial(t, order);
  const permit = r.connections.find(f => f.field === "Bank.post.permit");
  assert.deepEqual(permit.sources, [{
    event: "Approvals.check::Granted", path: [], required: true,
    matches: [{ sources: ["Approvals.check.order"], uses: ["Bank.post.order"] }],
  }]);
  const posting = r.connections.find(f => f.field === "Ledger.record.item.posting");
  assert.equal(posting.sources.length, 2);
  assert.ok(posting.sources.every(s => !s.required));
  const text = run([]).stdout;
  assert.match(text, /Same value for Approvals.check.order and Bank.post.order/);
  assert.doesNotMatch(text, /Same value for Approvals.check.order.fee/);
  assert.match(text, /Bank.lookup::NotFound/);
  const switched = trial(t, order.replace("payment(operation, payee, currency, gross), authorization",
    "payment(payee, operation, currency, gross), authorization"));
  const modified = switched.r.connections.find(f => f.field === "Bank.post.permit");
  assert.ok(modified.sources[0].matches.length);
  assert.ok(modified.sources[0].matches.every(m => !m.uses.includes("Bank.post.order")));
  const dropped = trial(t, order.replace("gross), authorization", "gross), payee"));
  assert.ok(!dropped.r.connections.some(f => f.field === "Bank.post.permit"));
  const constant = trial(t, order.replaceAll("payment(operation, payee, currency, gross)",
    'payment("wrong", "wrong", "USD", 100)'));
  assert.equal(constant.r.status, "analyzed", JSON.stringify(constant.e.current.diagnostics));
  assert.deepEqual(constant.r.connections.find(f => f.field === "Bank.post.permit").sources[0].matches, []);
});

test("a preserved upgrade requires a copy proof and a sample of old SQLite instances", t => {
  const original = `module Jobs
version 1
event { Take }
states v1 { Waiting { a: String, b: String } terminal Done(String) }
machine Jobs(job: String, owner: String) {
  init() => enter Waiting { a: job, b: owner }
  state Waiting(s) { on Take => enter Done(s.a) }
}`;
  const upgraded = original.replace("version 1", "version 2").replace(/states v1 .+/, line =>
    [line, line.replace("v1", "v2"), "migrate v1 -> v2 { Waiting(s) => Waiting { a: s.a, b: s.b } Done(r) => Done(r) }"].join("\n"));
  const { r, e } = trial(t, original, upgraded, [], true);
  assert.equal(e.proof.migration.status, "proved");
  assert.equal(e.upgrade.status, "sampled", e.upgrade.error);
  assert.equal(r.status, "preserved", r.error);
  // Identity behind a calculation is outside the direct copy fragment.
  const hidden = trial(t, original, upgraded.replace("a: s.a", 'a: s.a + ""'));
  assert.equal(hidden.e.proof.status, "proved", hidden.e.proof.error);
  assert.equal(hidden.e.upgrade.status, "sampled", hidden.e.upgrade.error);
  assert.equal(hidden.r.status, "unverified", hidden.r.error);
  assert.match(hidden.r.blocked, /directly/);
});

test("a receipt alias is now proved by a checked rewrite", t => {
  const candidate = intro.replace("enter Paid(receipt)", "let saved = receipt\n      enter Paid(saved)");
  const { r, e } = trial(t, intro, candidate, [], true);
  assert.equal(r.status, "preserved", r.error);
  assert.equal(e.proof.status, "proved");
  assert.ok(e.proof.normalizations.includes("a local alias"));
  assert.equal(e.search, undefined);
});

test("inconclusive equality cannot pass on a sample alone", t => {
  const candidate = intro.replace("enter Paid(receipt)", 'let saved = receipt + ""\n      enter Paid(saved)');
  const { r, e } = trial(t, intro, candidate);
  assert.equal(e.proof.status, "unverified", r.error);
  assert.equal(e.search.status, "sampled", e.search.error);
  assert.equal(r.status, "unverified", JSON.stringify(r.changes).slice(0, 280));
});

test("review stops on a reproducible decision failure even when the graph looks fine", t => {
  const { r, e, run } = trial(t, intro.replace("pay(id, cents,", "pay(id, cents / (cents - cents),"));
  assert.equal(e.current.status, "analyzed");
  assert.equal(r.status, "failed", r.error);
  assert.equal(e.currentExecutions.firstFailure.replayed, true);
  assert.match(brief(r),/init · .*division by zero/);
  assert.match(run([]).stdout, /division by zero/);
});

test("equal guards can reject creation even when the control graph admits a payment", t => {
  const guarded = intro + "\ncontract { enforce amount on Bank.pay(dest, n) => n != cents }\n";
  const { r, run } = trial(t, guarded, guarded + "\n", [], true);
  assert.equal(r.evidence.proof.status, "proved");
  assert.equal(r.status, "failed", r.error);
  assert.equal(r.evidence.guardDomain.blockedStart, "Bank.pay");
  assert.match(brief(r), /Cannot start.*Bank.pay/);
  assert.match(brief(r), /SQLite refused a launch at amount/);
  assert.match(brief(r), /share this startup failure/);
  const text = run([]).stdout;
  assert.match(text, /Automatic model sets aside 1 contract item including 1 executable rule/);
  assert.match(text, /Model samples omit executable guards/);
  assert.match(text, /Equal guards can reject/);
  assert.match(text,/Cannot start.*Bank.pay/);
  // Leave one admissible amount outside the default sample. Even
  // rejection at every sampled start cannot establish impossibility.
  const conditional = guarded.replace("n != cents", "n == 73211");
  const { r: allowed } = trial(t, conditional, conditional + "\n", [], true);
  assert.equal(allowed.status,"preserved",allowed.error);
  assert.match(brief(allowed),/Equal guards can still reject the same input/);
  assert.doesNotMatch(brief(allowed),/Cannot start/);
  const actual = run(["--recover"]);
  assert.equal(actual.status, 1);
  assert.match(actual.stdout, /Recovery tests cover the candidate only/);
  assert.match(actual.stdout, /amount/);
});
