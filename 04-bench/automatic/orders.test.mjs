import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { subjects } from "../auto-holdout/subjects.mjs";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const source = id => subjects.find(x => x.id === id).source;
function sample(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), text);
  return {
    run: () => orderSamples(gamma, join(dir, "app.gamma")),
    text: () => invoke(dir, gamma, ["review", "app.gamma"]).stdout,
    review: () => JSON.parse(invoke(dir, gamma, ["review", "app.gamma", "--json"]).stdout),
  };
}
function only(result) {
  assert.equal(result.status, "sampled", result.error ?? JSON.stringify(result.gaps));
  assert.equal(result.differences.length, 1);
  const d = result.differences[0];
  assert.ok(d.replayed);
  assert.deepEqual(d.before.map(x => x.event), d.after.map(x => x.event).reverse());
  assert.ok(d.before[0].committed[0].atMs === d.atMs && d.after[0].committed[0].atMs === d.atMs);
  return d;
}

test("a strict test gives two public answers exactly at the deadline", async t => {
  for (const name of ["unchanged", "alias", "new-window"]) {
    const r = await sample(t, source("appointment/" + name)).run();
    assert.equal(r.explored.compared, 1);
    assert.equal(r.explored.different, 0);
  }
  const strict = sample(t, source("appointment/strict-cutoff"));
  const { status, evidence } = strict.review();
  assert.equal(status, "analyzed");
  const d = only(evidence.orders);
  assert.equal(d.atMs, 3000);
  assert.equal(d.kind, "timer-caller");
  assert.deepEqual(d.change, { path: "views.v1.status", before: "no-show", after: "checked-in" });
  assert.equal(d.before[1].status, "already finished");
  assert.equal(d.after[1].status, "cancelled");
  const text = strict.text();
  assert.match(text, /Order matters at 3s in Waiting/);
  assert.match(text, /Expired first gives "no-show"/);
  assert.match(text, /CheckIn first gives "checked-in"/);
  const early = only(await sample(t, source("appointment/early-wake")).run());
  assert.equal(early.atMs, 2000);
  assert.equal(early.outcomes[1].views.v1.deadline, 3000);
});

test("the same reply goes to the same attempt in both orders", async t => {
  for (const name of ["unchanged", "reverse-order"]) {
    const r = await sample(t, source("checklist/" + name)).run();
    assert.ok(r.explored.compared >= 4);
    assert.equal(r.explored.skipped, 0);
    assert.equal(r.explored.different, 0);
  }
  for (const name of ["accept-one", "cancel-other"]) {
    const r = await sample(t, source("checklist/" + name)).run();
    const d = only(r);
    assert.equal(d.kind, "reply-reply");
    assert.deepEqual(d.calls.map(c => c.payload.ref), ["pass-1", "permit-1"]);
    assert.deepEqual(d.before.map(x => [x.event.kind, x.event.attemptId, x.status]), [
      ["Catalog.exists::Listed", 1, "handled"], ["Catalog.exists::Absent", 2, "retired"],
    ]);
    assert.deepEqual(d.change, { path: "views.v1", before: name === "accept-one" ? "Ready" : "Checking", after: "Blocked" });
  }
});

test("distinguish cancellation from firing an identically named replacement", async t => {
  const harmless = await sample(t, source("badge/keep-alarm")).run();
  assert.ok(harmless.explored.compared > 0);
  assert.equal(harmless.explored.different, 0);
  const d = only(await sample(t, source("badge/restart-alarm")).run());
  assert.equal(d.atMs, 7000);
  assert.equal(d.after[1].status, "cancelled");
  assert.equal(d.outcomes[0].requests[0].kind, "Press.print");
  assert.deepEqual(d.outcomes[1].requests, []);
  assert.equal(d.path[1].event.kind, "Press.proof::Ready");
});

const alarm = `module Alarm
version 1
external Sensor {
  send readonly read(timeout: Duration) -> Open | TimedOut
}
states v1 { Waiting terminal Done terminal Late }
machine Alarm() uses Sensor {
  init() => { send Sensor.read(timeout: 4s) enter Waiting }
  state Waiting after 2s => Due {
    on Due => enter Late
    on Sensor.read::Open => enter Done
    on Sensor.read::TimedOut => enter Late
  }
}
view v1 -> String { Waiting => "pending" Late => "too late" Done => "open" }`;

test("a pending answer can race a timer only while its request is still in flight", async t => {
  const d = only(await sample(t, alarm).run());
  assert.equal(d.kind, "timer-reply");
  assert.equal(d.atMs, 2000);
  assert.equal(d.calls[0].atMs, 0);
  assert.deepEqual(d.change, { path: "views.v1", before: "too late", after: "open" });
  assert.equal(d.before[1].status, "retired");
  const short = await sample(t, alarm.replace("4s", "1s")).run();
  assert.equal(short.status, "unreached", short.error);
  assert.equal(short.explored.compared, 0);
  const hidden = await sample(t, alarm.replace('"too late"', '"open"')).run();
  assert.equal(hidden.explored.compared, 1);
  assert.equal(hidden.explored.different, 0);
});

test("a rejecting guard cannot be silently turned into a different view", async t => {
  const reject = alarm.replace("Open |", "Open(String) |").replace("::Open =>", "::Open(x) =>")
    + "\ncontract { enforce only on Sensor.read::Open(x) => x != x }\n";
  const r = await sample(t, reject).run();
  assert.equal(r.status, "unreached", r.error);
  assert.ok(r.explored.skipped && r.gaps.includes("ContractError"));
  assert.deepEqual(r.differences, []);
});

test("a temporary pending result can require a further cancellation", () => {
  const stdout = invoke(import.meta.dirname, gamma, ["review", resolve(import.meta.dirname, "../exp2-payout/payout.gamma")]).stdout;
  assert.match(stdout, /first gives "Rejected" \(finished\)/);
  assert.match(stdout, /first gives "Pending" \(unfinished, Checks.cancel_budget outstanding\)/);
  assert.doesNotMatch(stdout, /first gives "Pending" \(finished\)/);
});

test("a first-response race can be the intended application", async t => {
  const text = readFileSync(join(import.meta.dirname, "lanes/race.gamma"), "utf8");
  const d = only(await sample(t, text).run());
  assert.deepEqual(d.change, { path: "views.v1", before: "left", after: "right" });
  assert.deepEqual(d.calls.map(c => c.payload.key), ["first", "second"]);
  const r = sample(t, text).review();
  assert.equal(r.status, "analyzed");
  assert.equal(r.evidence.orders.explored.different, 1);
});
