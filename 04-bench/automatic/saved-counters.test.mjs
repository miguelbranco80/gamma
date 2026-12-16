// Compare generated calculations with a fixed TLC archive. A changed
// implementation and an erroneous model can otherwise share all state names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-counters-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), out = join(dir, "archive");
  if (source.includes('use "./approval.gamma"')) {
    writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  }
  writeFileSync(file, source);
  const r = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const input = readArchive(out);
  return { file, input, probe: async (code = source) => {
    writeFileSync(file, code);
    return crosscheck(gamma, file, out);
  } };
}

const meter = `module Meter version 1
event { Advance }
states v1 { Ready { retry_count: Nat } }
machine Meter {
  init() => enter Ready { retry_count: 0 }
  state Ready(s) {
    on Advance => if s.retry_count < 3 { stay Ready { retry_count: s.retry_count + 1 } }
                  else { stay Ready(s) }
  }
}
view v1 -> String { Ready => "working" }`;
test("an unchanged state, view and request history can hide a different saved count", async t => {
  const { probe, file } = setup(t, meter);
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.deepEqual(good.explored.savedCounters, { exact: 5, saturated: 0, unknown: 0 });
  for (const [from, to, steps, actual, expected] of [
    [": 0", ": 9", 0, 9, 0], ["+ 1", "+ 2", 1, 2, 1], ["+ 1", "+ 0", 1, 0, 1],
    ["stay Ready(s)", "stay Ready { retry_count: 0 }", 4, 0, 3],
  ]) {
    const changed = await probe(meter.replace(from, to));
    assert.equal(changed.status, "disagreement", changed.error);
    const d = changed.disagreement;
    assert.equal(d.check, "counter");
    assert.equal(d.field, "saved.retry_count");
    assert.equal(d.actual, actual);
    assert.deepEqual(d.possible, [expected]);
    assert.equal(d.trace.length, steps + 1);
    assert.ok(d.replayed);
    const { bindings: { meterMachine: m, meterViews } } = await compile(gamma, file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
    try {
      db.createInstance(m, "x", {});
      for (let i = 0; i < steps; i++) db.dispatchEvent(m, "x", { kind: "Advance" });
      const { state } = db.getState("x");
      assert.equal(meterViews.v1(state), "working");
      assert.equal(state.value.retryCount, actual);
    } finally { db.close(); }
  }
});

test("the initial and each retry count are checked before a later event needs the count", async t => {
  const payout = stripped("04-bench/exp2-payout/payout.gamma");
  const { probe } = setup(t, payout);
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.savedCounters.exact > 0);
  for (const [from, to, actual, expected, event] of [
    ["attempts: 1,", "attempts: 2,", 2, 1, "Approve"],
    ["p.attempts + 1", "1", 1, 2, "RetryNow"],
    ["p.attempts + 1", "p.attempts + 2", 3, 2, "RetryNow"],
  ]) {
    const changed = await probe(payout.replace(from, to));
    assert.equal(changed.status, "disagreement", changed.error);
    const d = changed.disagreement;
    assert.equal(d.field, "saved.attempts");
    assert.deepEqual([d.state, d.event, d.actual, d.possible], ["Paying", event, actual, [expected]]);
    assert.ok(d.replayed);
  }
});

test("saturated values give a lower bound only, unknown admits either choice", async t => {
  const source = meter.replace(": 0", ": 4");
  const { probe } = setup(t, source);
  const nine = await probe(source.replace(": 4", ": 9"));
  assert.equal(nine.status, "sampled", nine.error);
  assert.deepEqual(nine.explored.savedCounters, { exact: 0, saturated: nine.explored.decisions, unknown: 0 });
  const three = await probe(source.replace(": 4", ": 3"));
  assert.equal(three.status, "disagreement");
  assert.deepEqual(three.disagreement.possible, [{ atLeast: 4 }]);
  const input = setup(t, meter.replace("init()", "init(seed: Nat)").replace(": 0", ": seed"));
  const open = await input.probe();
  assert.equal(open.status, "sampled", open.error);
  assert.ok(open.explored.savedCounters.unknown > 0);
  assert.equal(open.explored.savedCounters.exact, 0);
});

test("slot declarations, bounds and raw DOT values must agree", t => {
  const { input } = setup(t, meter);
  const reject = (edit, reason) => {
    const copy = structuredClone(input);
    edit(copy);
    assert.throws(() => graph(copy), reason);
  };
  reject(a => delete a.report.projection.savedNumbers.retry_count, /saved counter fields/);
  reject(a => a.report.projection.savedNumbers.retry_count.saturatesAt = 3, /saved counter markers/);
  reject(a => a.tla = a.tla.replace("Unknown_retry_count == 5", "Unknown_retry_count == 8"), /saved counter markers/);
  reject(a => a.tla = a.tla.replace("0..Unknown_retry_count", "0..9"), /saved counter range/);
  reject(a => a.dot = a.dot.replaceAll("num_retry_count = 2", "num_retry_count = 6"), /invalid saved counter value/);
});

test("all counters must match the same startup choice", async t => {
  const source = `module Fork version 1
event { Poll }
states v1 { Ready { left: Nat, right: Nat } }
machine Fork {
  init(flag: Bool) => if flag { enter Ready { left: 1, right: 0 } }
                       else { enter Ready { left: 0, right: 1 } }
  state Ready(r) {
    on Poll => if r.left < 1 { stay Ready(r) }
               else if r.right < 1 { stay Ready(r) } else { stay Ready(r) }
  }
}`;
  const { probe } = setup(t, source);
  const valid = await probe();
  assert.equal(valid.status, "sampled", valid.error);
  const bad = await probe(source.replace("left: 1, right: 0", "left: 1, right: 1"));
  assert.equal(bad.status, "disagreement");
  assert.equal(bad.disagreement.event, "Init");
  assert.equal(bad.disagreement.field, "saved.right");
  assert.deepEqual(bad.disagreement.possible, [0]);
});

test("counter checks include FIFO decisions before leaving a transaction", async t => {
  const source = `module Changes version 1
event { Early Go }
states v1 { Hold Ready { retry_count: Nat } }
machine Changes {
  init() => enter Hold
  state Hold {
    defer Early
    on Go => enter Ready { retry_count: 0 }
  }
  state Ready(r) {
    ignore Go
    on Early => if r.retry_count < 3 { stay Ready { retry_count: r.retry_count + 1 } }
                else { stay Ready(r) }
  }
}`;
  const { probe } = setup(t, source);
  const clean = await probe();
  assert.equal(clean.status, "sampled", clean.error);
  const stuck = await probe(source.replace("+ 1", "+ 0"));
  assert.equal(stuck.status, "disagreement", stuck.error);
  const d = stuck.disagreement;
  assert.deepEqual(d.trace.slice(1).map(s => s.event.kind), ["Early", "Go"]);
  assert.ok(d.replayed && d.replay);
  assert.equal(d.event, "Early");
  assert.deepEqual(d.possible, [1]);
  assert.equal(d.actual, 0);
});
