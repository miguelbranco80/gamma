// No owner claims. The caller event can arrive early, be replayed, or be
// silently ignored. Each history is checked against independent expectations.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripped, invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const app = "04-bench/exp2-payout/";

function inspect(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-paths-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), source);
  writeFileSync(join(dir, "approval.gamma"), stripped(app + "approval.gamma"));
  const result = invoke(dir, bin, ["verify", "app.gamma", "--automatic", "--json"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const data = JSON.parse(result.stdout).automatic;
  assert.equal(data.omittedContractItems, 0);
  return { ...data, before: name => data.history.find(h => h.name === name) };
}

test("all paths to the bank include both checks and approval, including retries", t => {
  const a = inspect(t, stripped(app + "payout.gamma"));
  const payment = a.before("Bank.bank_payout");
  assert.deepEqual(payment.alwaysHandled, ["Approve", "Checks.run_budget::Pass", "Checks.run_compliance::Pass"]);
  assert.deepEqual(payment.triggeredBy, ["Approve", "RetryNow"]);
  assert.deepEqual(payment.alwaysQueuedEarlier, ["Checks.run_budget", "Checks.run_compliance"]);
  // Both initial requests commit together.
  assert.deepEqual(a.before("Checks.run_budget").alwaysQueuedEarlier, []);
  assert.deepEqual(a.before("Checks.run_compliance").alwaysQueuedEarlier, []);
  const paid = a.before("Paid");
  assert.deepEqual(paid.triggeredBy, ["Bank.bank_lookup::Found", "Bank.bank_payout::Paid"]);
  assert.deepEqual(paid.alwaysHandled, payment.alwaysHandled);
  assert.ok(paid.alwaysQueuedEarlier.includes(payment.name));
});

const text = `module File
version 1
event { Unlock Submit }
external Disk { send append(timeout: Duration) -> Ok | TimedOut | UncertainCrash }
states v1 { Closed Open Saving terminal Done }
machine File() uses Disk {
  init() => enter Closed
  state Closed {
    defer Submit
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

test("a bypass loses the earlier handler even when the send itself is unchanged", t => {
  const a = inspect(t, text);
  assert.deepEqual(a.before("Disk.append").alwaysHandled, ["Submit", "Unlock"]);
  assert.deepEqual(a.before("Done").alwaysHandled, ["Submit", "Unlock"]);
  assert.deepEqual(a.before("Done").alwaysQueuedEarlier, ["Disk.append"]);
  const bypass = text.replace("defer Submit", "on Submit => enter Open");
  const b = inspect(t, bypass);
  assert.deepEqual(b.before("Disk.append").alwaysHandled, ["Submit"]);
  assert.deepEqual(b.before("Done").alwaysHandled, ["Submit"]);
  const skipped = inspect(t, text.replace("on Unlock => enter Open", "on Unlock => enter Done"));
  assert.equal(skipped.before("Disk.append"), undefined);
  assert.deepEqual(skipped.before("Done").alwaysHandled, ["Unlock"]);
  assert.deepEqual(skipped.before("Done").alwaysQueuedEarlier, []);
});

test("a resource can stay live although there is a path to close it", t => {
  const s = stripped(app + "tests/fixtures/drain.gamma");
  const a = inspect(t, s);
  assert.deepEqual(a.obligations.liveIn, ["Checking", "Draining"]);
  assert.ok(a.obligations.neverEmpty);
  assert.equal(a.obligations.noRouteToEmpty, null);
  assert.deepEqual(a.before("Rejected").alwaysHandled, ["Compliance.cancel::Drained", "Failed"]);
  const b = inspect(t, s.replace(
    /on Compliance.cancel::Drained => \{[^]*?\n    \}/, "on Compliance.cancel::Drained => { send Compliance.cancel(d.job.id, timeout: 5s) stay Draining(d) }"));
  assert.deepEqual(b.obligations.noRouteToEmpty.tags, ["Checking", "Draining"]);
  assert.equal(b.before("Rejected"), undefined);
});

test("a second acknowledgement can disappear even when the handler name survives", t => {
  const two = `module Dispatch
version 1
event { Confirm Reset }
external Queue { send push(timeout: Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Zero One Pushing terminal Done }
machine Dispatch uses Queue {
  init() => enter Zero
  state Zero {
    ignore Reset
    on Confirm => enter One
  }
  state One {
    on Reset => enter Zero
    on Confirm => { send Queue.push(timeout: 1s) enter Pushing }
  }
  state Pushing {
    ignore Confirm, Reset
    on Queue.push::{Saved | TimedOut | UncertainCrash} => enter Done
  }
}`;
  const one = two.replace("enter One", "{ send Queue.push(timeout: 1s) enter Pushing }");
  const a = inspect(t, two), b = inspect(t, one);
  const dir = mkdtempSync(join(tmpdir(), "gamma-earlier-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "two.gamma"), two);
  writeFileSync(join(dir, "one.gamma"), one);
  const diff = invoke(dir, bin, ["review", "two.gamma", "one.gamma", "--json"]);
  assert.equal(diff.status, 1);
  const result = JSON.parse(diff.stdout);
  assert.equal(result.status, "changed");
  const changes = result.changes.filter(x => x.kind === "fewer-handled");
  assert.deepEqual(changes.map(x => x.subject).sort(), ["request Queue.push", "terminal Done"]);
  assert.ok(changes.every(c => c.from === 2 && c.to === 1 && c.event === "Confirm"));
  for (const name of ["Queue.push", "Done"]) {
    assert.deepEqual(a.before(name).alwaysHandled, b.before(name).alwaysHandled);
    assert.deepEqual(a.before(name).minimumHandled, { Confirm: 2 });
    assert.deepEqual(b.before(name).minimumHandled, { Confirm: 1 });
  }
});
