// Reproduce the README end to end, including the deliberately wrong edit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const here = import.meta.dirname;
const gamma = resolve(here, "../../../compiler/bin/gamma");
const rule = join(here, "payout.outcomes.json");
const flags = process.argv.slice(2);
if (flags.length && (flags.length !== 1 || flags[0] !== "--verify")) {
  console.error("Usage: npm run demo [-- --verify]");
  process.exit(2);
}
const source = readFileSync(join(here, "payout.gamma"), "utf8");
const blind = source.replace("    on Bank.pay::{TimedOut | UncertainCrash} => {",
  `    on Bank.pay::UncertainCrash => {
      send Bank.pay(id, cents, timeout: 5s)
      enter Paying
    }
    on Bank.pay::TimedOut => {`);
assert.notEqual(blind, source);

function run(cwd, expected, command, ...args) {
  const child = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 60000 });
  if (child.error) throw child.error;
  if (child.status !== expected) {
    if (args.includes("--json") && child.stdout) {
      const report = JSON.parse(child.stdout);
      if (report.diagnostics?.length) throw new Error(report.diagnostics[0].message);
    }
    throw new Error(child.stdout + child.stderr || command + " exited unexpectedly");
  }
  return child.stdout;
}

function ledger(dir) {
  const db = new DatabaseSync(join(dir, "bank.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT rowid, id, cents FROM debits ORDER BY rowid").all()
      .map(({ rowid, id, cents }) => ({ operation: "order-7", body: { id, cents }, receipt: "receipt-" + rowid }));
  } finally {
    db.close();
  }
}

function replay(dir, retry) {
  mkdirSync(dir);
  writeFileSync(join(dir, "payout.gamma"), retry ? blind : source);
  copyFileSync(join(here, "worker.mjs"), join(dir, "worker.mjs"));
  run(dir, 0, gamma, "build", "payout.gamma", "generated.ts", "--local");

  run(dir, 42, process.execPath, "worker.mjs", "first");
  assert.deepEqual(ledger(dir).map(r => r.body), [{ id: "order-7", cents: 4200 }]);
  const result = JSON.parse(run(dir, 0, process.execPath, "worker.mjs", "restart"));
  assert.equal(result.before, "Paying");
  assert.deepEqual(result.steps, [
    ["Bank.pay::UncertainCrash", retry ? "Paying" : "Checking"],
    [retry ? "Bank.pay::Posted" : "Bank.lookup::Found", "Paid"],
  ]);
  assert.deepEqual(result.after, { tag: "Paid", value: retry ? "receipt-2" : "receipt-1" });
  const entries = ledger(dir);
  const rows = entries.map(({ body }) => [body.id, body.cents]);
  // Each bank file is scoped to one authorized operation.
  writeFileSync(join(dir, "history.json"), JSON.stringify({
    orders: [{ operation: "order-7", args: { id: "order-7", cents: 4200 } }],
    statement: { complete: true, entries },
    results: [{ operation: "order-7", value: result.after }],
  }));
  assert.deepEqual(rows, Array(retry ? 2 : 1).fill(["order-7", 4200]));
  const states = [result.before, ...result.steps.map(step => step[1])];
  const dollars = rows.reduce((sum, [, cents]) => sum + cents, 0) / 100;
  console.log((retry ? "Retry   " : "Lookup  ") + states.join(" → ").padEnd(26) +
    rows.length + (rows.length === 1 ? " debit  $" : " debits $") + dollars);
}

function verify(dir, retry) {
  copyFileSync(join(here, "payout.policy"), join(dir, "payout.policy"));
  const report = JSON.parse(run(dir, retry ? 1 : 0, gamma, "verify", "payout.gamma",
    "--policy", "payout.policy", "--require", "Inv_no_blind_retry", "--require", "Reach_recovered",
    "--outcomes", rule, "--require", "Outcome_Payment", "--json"));
  if (report.status === "unverified") throw new Error(report.diagnostics[0].message);
  const observed = JSON.parse(run(dir, retry ? 1 : 0, gamma, "audit", rule, "history.json", "--json"));
  if (!retry) {
    assert.equal(report.status, "bounded");
    assert.equal(report.outcomes.status, "bounded");
    assert.equal(observed.status, "matched");
    assert.ok(report.witnesses.some(w => w.name === "Reach_recovered" && w.status === "reached"));
    console.log("Lookup  BOUNDED · " + report.distinctStates + " states · witness reached");
  } else {
    assert.equal(report.status, "counterexample");
    assert.equal(report.outcomes.violation, "AtMostOnce");
    assert.ok(observed.problems.some(p => p.reason === "duplicate-commit"));
    assert.ok(report.claims.some(c => c.name === "Inv_no_blind_retry" && c.status === "violated"));
    assert.equal(report.trace.at(-1).event, "Bank.pay::UncertainCrash");
    console.log("Retry   COUNTEREXAMPLE · Inv_no_blind_retry");
    for (const step of report.trace) console.log("        " + step.event + " → " + step.state);
  }
}

function guard(dir, program, retry) {
  mkdirSync(dir);
  writeFileSync(join(dir, "client.gamma"), program);
  run(dir, 0, gamma, "build", "client.gamma", "generated.ts", "--local");
  const worker = join(here, "guarded.mjs");
  if (retry) run(dir, 42, process.execPath, worker, "first");
  const result = JSON.parse(run(dir, 1, process.execPath, worker, retry ? "restart" : "first"));
  assert.equal(result.blocked, "request");
  assert.deepEqual(result.calls, []);
  assert.equal(result.history.statement.entries.length, retry ? 1 : 0);
  assert.equal(result.value.tag, "Paying");
}

const work = mkdtempSync(join(tmpdir(), "gamma-payout-"));
try {
  const lookup = join(work, "lookup");
  const retry = join(work, "retry");
  console.log("Local bank · debit saved, reply lost");
  replay(lookup, false);
  replay(retry, true);
  if (flags.includes("--verify")) {
    console.log();
    verify(lookup, false);
    verify(retry, true);
    console.log("Audit   matched the lookup · caught two debits on retry");
    guard(join(work, "bad-id"), source.replace("send Bank.pay(id,", 'send Bank.pay("other",'), false);
    guard(join(work, "repeat"), blind, true);
    console.log("Guard   blocked the wrong ID before payment · blocked the retry after 1 debit");
  }
} catch (err) {
  console.error("Payout demo failed.", err.message);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
