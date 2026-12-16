// These histories check which API the proposed relation could serve.
// No runtime observation is an input to the Rust proof.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";

const root = resolve(import.meta.dirname, "../../..");
const gamma = join(root, "compiler/target/release/gamma");
const original = join(root, "04-bench/auto-holdout/field/pickup/app.gamma");
const split = join(import.meta.dirname, "pickup.gamma");
const id = "pickup";
const args = { parcel: "books", station: "West" };
const slot = { ...args, lease: "valid", bay: "9" };
const slip = { slot, slip: "opened" };

function program(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-views-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pickup.gamma");
  writeFileSync(file, text);
  const p = spawnSync(gamma, ["check", file], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  return file;
}

function edited(t, before, after) {
  const source = readFileSync(split, "utf8");
  const changed = source.replace(before, after);
  assert.notEqual(changed, source);
  return program(t, changed);
}

function inspect(expected, a, b) {
  const p = spawnSync(process.execPath, [join(import.meta.dirname, "probe.mjs"), a, b], {
    encoding: "utf8", timeout: 30_000,
  });
  assert.ifError(p.error);
  assert.equal(p.status, expected === "proved" ? 0 : 2, p.stdout + p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.status, expected);
  assert.deepEqual(result.proven, expected === "proved" ? ["freshViewEquivalence"] : []);
  return result;
}

test("the projection pairs both recovery states in either direction", t => {
  const proof = inspect("proved", original, split), reverse = inspect("proved", split, original);
  assert.equal(proof.commonDigest, reverse.commonDigest);
  assert.deepEqual(proof.pairs.filter(([tag]) => tag === "Tracing"), [
    ["Tracing", "AfterTimeout"], ["Tracing", "AfterCrash"],
  ]);
  assert.deepEqual(reverse.pairs, proof.pairs.map(([x, y]) => [y, x]));
  const renamed = program(t, readFileSync(original, "utf8").replaceAll("Finding", "LocatingSlot"));
  assert.deepEqual(inspect("proved", original, renamed).pairs[0], ["Finding", "LocatingSlot"]);
});

test("terminal data, checks, timing and effect arguments remain strict", t => {
  const head = "state AfterTimeout(slot) {\n    ignore Scan\n    ";
  for (const [from, to] of [
    [head + "ignore Cancel", head + "on Cancel => enter Releasing(slot)"],
    [head + "ignore Cancel", head + "on Cancel => enter Cancelled"],
    [head + "ignore Cancel", head + "defer Cancel"],
    ["after 60s", "after 61s"],
    ["stay Offered(offer)", "enter Offered(offer)"],
    ["history(slot, timeout: 3s)", "history(slot, timeout: 5s)"],
    ["enter AfterTimeout(slot)", 'enter AfterTimeout(slot with { lease: "lost" })'],
    ["if confirms(slot, proof)", 'if proof.slip != ""'],
    ["if now >= offer.deadline", "if now > offer.deadline"],
    ['label: "Working"', 'label: "Ready"'],
    [/Opened\(/g, "Confirmed("],
  ]) inspect("unverified", original, edited(t, from, to));
  // The view conceals the final slip. Its value is still a terminal result.
  const hide = path => readFileSync(path, "utf8").replace("detail: slip", 'detail: ""');
  const a = program(t, hide(original));
  inspect("proved", a, program(t, hide(split)));
  const wrong = program(t, hide(split).replace("enter Opened(proof.slip)", 'enter Opened("other")'));
  inspect("unverified", a, wrong);
});

test("a declared view is required and all executable guards are compared", t => {
  const source = readFileSync(original, "utf8"), candidate = readFileSync(split, "utf8");
  const noView = program(t, source.split("\nview ")[0]);
  assert.match(inspect("unverified", noView, noView).error, /view/);
  const rule = "\ncontract { enforce route on Locker.history(s) => s.parcel == parcel }";
  const a = program(t, source + rule), b = program(t, candidate + rule);
  assert.equal(inspect("proved", a, b).before.guarded, true);
  inspect("unverified", a, split);
  inspect("unverified", a, program(t, candidate + rule.replace("s.parcel", "s.station")));
});

async function run(file, crash = false) {
  const { bindings: { createPickup, pickupViews } } = await compile(gamma, file);
  let now = 0;
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "own", nowMs: () => now, leaseDurationMs: 5000 });
  const lost = Error("release dispatched, answer lost");
  const views = [], calls = [], raw = [];
  let cancellation;
  const send = handler => async (request, ctx) => {
    calls.push([handler, request, ctx.attemptId, ctx.timeoutMs, ctx.safeUntilMs]);
    if (handler === "locate") return { tag: "Assigned", value: slot };
    if (handler === "release") {
      if (crash) throw lost;
      return { tag: "TimedOut" };
    }
    const state = client.get(id).state;
    const worker = client.runner.getState(id).state;
    const ack = client.cancel(id);
    raw.push(state.tag, worker.tag, ack.state.tag);
    views.push(pickupViews.v1(state), pickupViews.v1(ack.state));
    cancellation = [ack.accepted, ack.duplicate, ack.deferred, ack.emits];
    return { tag: "Found", value: slip };
  };
  const client = createPickup({ db, externals: {
    Directory: { locate: send("locate") },
    Locker: { release: send("release"), history: send("history") },
  } });
  try {
    client.create(id, args);
    await client.runner.pump(id);
    const alarm = client.get(id).wake;
    now = 10;
    client.scan(id, { bay: slot.bay });
    now = 20;
    if (crash) await assert.rejects(client.runner.pump(id), e => e === lost);
    else await client.runner.pump(id);
    now = 15_000;
    await client.runner.pumpUntilQuiescent(id);
    const last = client.get(id);
    views.push(pickupViews.v1(last.state));
    const result = db.listActiveInstanceIds().length ? null : last.state;
    return { raw, observed: { alarm, calls, views, cancellation, result, wake: last.wake } };
  } finally {
    await client.close();
    db.close();
  }
}

test("a timed-out call and an abandoned claim lead to different raw worker states", async () => {
  for (const crash of [false, true]) {
    const before = await run(original, crash), after = await run(split, crash);
    assert.deepEqual(before.raw, Array(3).fill("Tracing"));
    assert.deepEqual(after.raw, Array(3).fill(crash ? "AfterCrash" : "AfterTimeout"));
    assert.deepEqual(after.observed, before.observed);
    assert.deepEqual(after.observed.calls.map(([name]) => name), ["locate", "release", "history"]);
    assert.deepEqual(after.observed.result, { tag: "Opened", value: "opened" });
  }
});

test("a wrong state can keep the current view while losing the pending answer", async t => {
  const head = "state AfterTimeout(slot) {\n    ignore Scan\n    ";
  const change = replacement => edited(t, head + "ignore Cancel", head + replacement);
  const { observed: baseline } = await run(original);
  const { observed: wrong } = await run(change("on Cancel => enter Releasing(slot)"));
  assert.deepEqual(wrong.views.slice(0, 2), baseline.views.slice(0, 2));
  assert.equal(wrong.views[2].label, "Working");
  assert.equal(wrong.result, null);
  assert.equal(wrong.wake.kind, "Blocked");
  const { observed: cancelled } = await run(change("on Cancel => enter Cancelled"));
  assert.equal(cancelled.result.tag, "Cancelled");
  const { observed: later } = await run(edited(t, "after 60s", "after 61s"));
  assert.deepEqual(later.views, baseline.views);
  assert.equal(baseline.alarm.dueAtMs, 60_000);
  assert.equal(later.alarm.dueAtMs, 61_000);
});

test("raw decisions and saved rows still require their own checks", async () => {
  for (const [verb, expected] of [["compat", "incompatible"], ["refine", "unverified"]]) {
    const p = spawnSync(gamma, [verb, original, split, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(p.stdout).status, expected);
  }
  const { bindings: { createPickup } } = await compile(gamma, original);
  const { bindings: { pickupMachine: next } } = await compile(gamma, split);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "old", nowMs: () => 0 });
  const client = createPickup({ db, externals: {
    Directory: { async locate() { return { tag: "Assigned", value: slot }; } },
    Locker: { async release() { return { tag: "TimedOut" }; }, history: assert.fail },
  } });
  try {
    client.create(id, args);
    await client.runner.pump(id);
    client.scan(id, { bay: slot.bay });
    await client.runner.pump(id);
    assert.equal(client.get(id).state.tag, "Tracing");
    assert.throws(() => db.upgrade(next), { name: "ProtocolError" });
    assert.equal(client.get(id).state.tag, "Tracing");
  } finally {
    await client.close();
    db.close();
  }
});
