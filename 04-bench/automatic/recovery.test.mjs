// Expectations below come from reading the programs and the store contract.
// None is passed to discovery. No example files or provider implementations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "../..");
const gamma = join(repo, "compiler/bin/gamma");
const payout = "04-bench/exp2-payout/intro/payout.gamma";
const archive = "04-bench/exp6-first-use/files/main.gamma";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-recovery-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(file, options = ["--json"], expected = 0, root = repo) {
  const cli = join(root, "compiler/bin/recover.mjs");
  const call = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, gamma, file, ...options],
    { cwd: repo, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(call.error);
  assert.equal(call.status, expected, call.stderr + call.stdout.slice(-1200));
  return options.includes("--json") ? JSON.parse(call.stdout) : call.stdout;
}

const events = outcome => outcome.trace.filter(s => s.event).map(s => s.event);
function find(r, cut, kind) {
  const result = r.cases.find(c => c.cut === cut && c.kind === kind);
  assert.ok(result, cut + " " + kind);
  return result;
}

test("Payout cannot distinguish the two sides of recipient commit. A forced copy is separate from a program retry", () => {
  const r = run(payout);
  assert.equal(r.status, "sampled");
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(r.programRepeats, []);
  assert.equal(r.crashes, 6);
  assert.equal(r.redeliveries, 5);
  const before = find(r, "before-write", "Bank.pay"), after = find(r, "after-write", "Bank.pay");
  assert.equal(before.machineDigest, after.machineDigest);
  assert.ok(after.args.cents > 0);
  assert.deepEqual(after.interrupted.payload, after.args);
  assert.equal(before.saved.writes.length, 0);
  assert.deepEqual(after.saved.writes, [{ kind: "Bank.pay", payload: after.args, ordinary: 1, idempotent: 1 }]);
  assert.equal(after.saved.work[0].status, "Dispatched");
  assert.deepEqual(after.recovery.transportCopy, { ...after.saved.writes[0], ordinary: 2 });
  assert.deepEqual(new Set(after.recovery.outcomes.map(o => [...events(o), o.state.tag].join(" "))), new Set([
    "Bank.pay::UncertainCrash Bank.lookup::Found Paid",
    "Bank.pay::UncertainCrash Bank.lookup::Missing NeedsReview",
    "Bank.pay::UncertainCrash Bank.lookup::TimedOut NeedsReview",
  ]));
  for (const c of [before, after]) for (const o of c.recovery.outcomes) {
    assert.deepEqual(o.writes, c.saved.writes);
    assert.deepEqual(o.trace.filter(s => s.send).map(s => s.send), ["Bank.lookup"]);
  }
  const read = find(r, "read-in-flight", "Bank.lookup");
  const [check] = read.recovery.checks;
  assert.equal(check.event.claimGen, 1);
  assert.equal(check.activeGeneration, 2);
  for (const o of read.recovery.outcomes) {
    assert.equal(o.trace[0].attemptId, check.event.attemptId);
    assert.equal(o.trace[0].claimGen, 2);
  }
});

test("one changed decision repeats a payment after a negative answer without any transport copy", t => {
  const file = join(scratch(t), "retry.gamma");
  writeFileSync(file, readFileSync(join(repo, payout), "utf8")
    .replace("enter NeedsReview", "send Bank.pay(id, cents, timeout: 5s) enter Paying"));
  const r = run(file);
  assert.deepEqual(r.programRepeats.map(w => w.operation), ["Bank.pay"]);
  const { caseIndex, outcomeIndex } = r.programRepeats[0];
  const row = r.cases[caseIndex], outcome = row.recovery.outcomes[outcomeIndex];
  assert.equal(row.cut, "after-write");
  assert.deepEqual(events(outcome).slice(0, 2), ["Bank.pay::UncertainCrash", "Bank.lookup::TimedOut"]);
  const missing = row.recovery.outcomes.find(o => events(o).includes("Bank.lookup::Missing") && o.trace.some(s => s.repeat));
  assert.ok(missing);
  assert.deepEqual(events(missing).slice(0, 2), ["Bank.pay::UncertainCrash", "Bank.lookup::Missing"]);
  for (const repeat of [outcome, missing]) {
    assert.deepEqual(repeat.writes, [{ kind: "Bank.pay", payload: row.args, ordinary: 2, idempotent: 1 }]);
  }
});

test("Archive reaches a later write, obeys generated reply checks and shows the actual repeat in plain text", t => {
  const dir = join(scratch(t), "run");
  const text = run(archive, ["--out", dir]);
  assert.match(text, /Program repeated Vault\.publish/);
  assert.match(text, /Vault\.lookup::Absent .*send Vault\.publish again/);
  assert.match(text, /2 ordinary records, 1 with exact deduplication/);
  const r = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  assert.deepEqual(r.gaps, []);
  const row = find(r, "after-write", "Vault.publish");
  assert.deepEqual(row.prefix.filter(s => s.send).map(s => s.send), ["Vault.inspect", "Vault.publish"]);
  assert.equal(row.interrupted.attemptId, 2);
  const found = row.recovery.outcomes.find(o => events(o).includes("Vault.lookup::Found"));
  assert.equal(found.trace.find(s => s.send === "Vault.lookup").reply.value, row.args.sha256);
  assert.deepEqual(found.views.v1, { phase: "archived", digest: row.args.sha256 });
  assert.deepEqual(run(archive), r, "program-generated examples and report must be reproducible");
});

test("rollback, committed event IDs and fired timer IDs survive a real reboot", () => {
  const r = run("04-bench/exp6-first-use/appointments/main.gamma");
  const before = find(r, "before-input-commit", "CheckIn"), after = find(r, "input-committed", "CheckIn");
  assert.equal(before.saved.state.tag, "Waiting");
  assert.equal(before.recovery.outcomes[0].state.tag, "Present");
  assert.equal(after.saved.state.tag, "Present");
  assert.equal(before.recovery.redelivered, after.machineDigest);
  assert.deepEqual(before.recovery.checks, after.recovery.checks);
  assert.ok(after.recovery.checks[0].event.eventId);
  const fired = find(r, "pump-committed", "Expired");
  assert.equal(fired.recovery.checks[0].event.timerId, 1);
  assert.equal(fired.saved.state.tag, "NoShow");
  assert.equal(fired.prefix.at(-1).atMs, 3000);
});

test("the same read in two Print waits gets separate interruptions and a later write reaches a public answer", () => {
  const r = run("04-bench/exp6-first-use/print/main.gamma");
  assert.deepEqual(r.cases.filter(c => c.cut === "read-in-flight").map(c => c.state), ["Checking", "Reconciling"]);
  const row = find(r, "after-write", "Spool.create");
  assert.deepEqual(row.interrupted.payload, { key: row.args.operation, content: row.args.content });
  const found = row.recovery.outcomes.filter(o => events(o).includes("Spool.inspect::Found"));
  assert.ok(found.some(o => o.views.v1 === "Queued"));
  assert.ok(found.some(o => o.views.v1 === "Conflict"));
  assert.deepEqual(r.programRepeats, []);
});

test("a one-line database mutation admits a stale answer during live read recovery", t => {
  const root = scratch(t);
  for (const path of ["compiler/bin", "runtime/src"]) cpSync(join(repo, path), join(root, path), { recursive: true });
  const file = join(root, "runtime/src/sqlite-store.ts"), source = readFileSync(file, "utf8");
  const mutated = source.replace("AND claim_gen = ? AND status = 'Dispatched' AND kind = ?",
    "AND claim_gen >= ? AND status = 'Dispatched' AND kind = ?");
  assert.notEqual(mutated, source);
  writeFileSync(file, mutated);
  const r = run(payout, ["--json"], 1, root);
  assert.equal(r.status, "failed");
  assert.match(r.message, /Replayed Bank\.lookup::Found was accepted or changed durable data/);
});

test("an existing local Writer is explicitly outside the one-machine test", () => {
  const r = run("04-bench/exp5-publish/publish.gamma", ["--json"], 1);
  assert.equal(r.status, "unsupported");
  assert.match(r.message, /second machine/);
});

test("typed caller probes reach a guarded payment without an example approval", () => {
  const file = "04-bench/exp2-payout/payout.gamma";
  // Use the public entry point, including the Rust launcher.
  const r = spawnSync(gamma, ["recover", file, "--json"], {
    cwd: repo, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr + r.stdout.slice(-500));
  const report = JSON.parse(r.stdout);
  assert.ok(report.discovery.equalityProbes > 0);
  const payment = find(report, "after-write", "Bank.bank_payout");
  const lookup = find(report, "read-in-flight", "Bank.bank_lookup");
  const order = payment.interrupted.payload;
  assert.equal(order.key, "payout:" + payment.args.req);
  assert.equal(order.token.req, payment.args.req);
  assert.equal(order.amount, payment.args.amount);
  assert.equal(lookup.interrupted.payload.key, order.key);
  // An uncertain recovery followed by a timeout also admits a second
  // command. This variant does not need a negative lookup result.
  const retry = payment.recovery.outcomes.find(o => events(o).includes("Bank.bank_lookup::TimedOut")
    && o.trace.some(s => s.repeat && s.send === "Bank.bank_payout"));
  assert.ok(retry);
  assert.equal(retry.writes.find(w => w.kind === "Bank.bank_payout").ordinary, 2);
  assert.equal(retry.writes.find(w => w.kind === "Bank.bank_payout").idempotent, 1);
  assert.ok(report.gaps.length > 0);
});
