// Independent checks of the proof-only rewrites against unmodified generated code.
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../compiler/target/release/gamma");

function program(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-refactor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "delivery.gamma");
  writeFileSync(file, source);
  // A typo which merely makes a mutation invalid is a broken control.
  const check = spawnSync(gamma, ["check", file], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return file;
}

function inspect(expected, before, after, ...args) {
  const p = spawnSync(gamma, ["refine", before, after, "--json", ...args], { encoding: "utf8", timeout: 20000 });
  assert.ifError(p.error);
  const result = JSON.parse(p.stdout);
  assert.equal(p.status, expected === "proved" ? 0 : 2, p.stdout + p.stderr);
  assert.equal(result.status, expected);
  assert.deepEqual(result.proven, expected === "proved" ? ["freshDecisionEquivalence"] : []);
  return result;
}

const request = "send Desk.find(saved.stamp.label, timeout: 4s)";
const condition = "saved.stamp.label == submitted.label";
const base = `module Delivery
version 1
type Label = String where self != "!"
type Stamp { label: Label }
type Shipment { stamp: Stamp, deadline: Instant }
event { Refresh(Shipment) Submit(Stamp) }
external Desk { send readonly find(key: String, timeout: Duration) -> Found(String) | TimedOut }
states v1 { Open(Shipment) Sent terminal Delivered(String) terminal Closed }
machine Delivery(order: Shipment, other: String, divisor: Int) uses Desk {
  init() => enter Open(order)
  state Open(saved) after 7s => Expire {
    ignore Refresh
    on Expire => enter Closed
    on Submit(submitted) => {
      if now >= saved.deadline { enter Closed }
      else {
        if saved.stamp.label == submitted.label {
          send Desk.find(saved.stamp.label, timeout: 4s)
          enter Sent
        } else { stay Open(saved) }
      }
    }
  }
  state Sent {
    ignore Refresh, Submit
    on Desk.find::Found(id) => enter Delivered(id)
    on Desk.find::TimedOut => enter Closed
  }
}`;
const rewrite = base.replace("machine Delivery", "fn copy(x: String) -> String { x }\nmachine Delivery")
  .replace("ignore Refresh", "on Refresh => stay Open(saved)")
  .replace("if now >= saved.deadline", "let late = now >= saved.deadline if late")
  .replace(condition, "submitted.label == saved.stamp.label")
  .replace(request, "let key = saved.stamp.label " + request.replace("saved.stamp.label", "copy(key)"))
  .replace("=> enter Delivered(id)", "=> { if id != id { stay Sent } else { enter Delivered(id) } }");

async function execute(file, { value = "A", submitted = value, at = 3000, divisor = 1 } = {}) {
  const { bindings: { deliveryMachine } } = await compile(gamma, file);
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
  const requests = [];
  const runner = createRunner(deliveryMachine, store, {
    execEmit: assert.fail,
    async execSend({ attemptId, kind, payload }) {
      requests.push([attemptId, kind, payload.key]);
      return { tag: "Found", value: "seen/" + payload.key };
    },
  });
  try {
    const order = { stamp: { label: value }, deadline: 5000 };
    runner.create("one", { order, other: "other", divisor });
    now = 1000;
    const refresh = runner.dispatch("one", {
      kind: "Refresh", payload: { stamp: { label: "replacement" }, deadline: 5000 },
    });
    const wake = runner.wake("one");
    now = at;
    runner.dispatch("one", { kind: "Submit", payload: { label: submitted } });
    await runner.pump("one");
    return { refresh, wake, requests, state: runner.getState("one").state };
  } finally { store.close(); }
}

test("checked aliases, a scalar helper, reversed tests and a silent stay preserve real decisions", async t => {
  const a = program(t, base), b = program(t, rewrite);
  const proof = inspect("proved", a, b);
  assert.notEqual(proof.before.digest, proof.after.digest);
  assert.equal(proof.commonDigest, inspect("proved", b, a).commonDigest);
  assert.deepEqual(proof.obligations, []);
  assert.deepEqual(proof.normalizations, [
    "a caller event that leaves the state unchanged", "a comparison in reverse order",
    "a constant branch", "a local alias", "a value compared with itself", "an identity helper",
  ]);
  for (const opts of [{}, { value: "" }, { submitted: "different" }, { at: 4999 }, { at: 5000 }]) {
    const actual = await execute(b, opts);
    assert.deepEqual(actual, await execute(a, opts));
    assert.equal(actual.wake.dueAtMs, 7000);
    const value = opts.value ?? "A";
    const matched = opts.submitted === undefined && (opts.at ?? 3000) < 5000;
    assert.deepEqual(actual.requests, matched ? [[1, "Desk.find", value]] : []);
    assert.equal(actual.state.tag, matched ? "Delivered" : opts.at === 5000 ? "Closed" : "Open");
  }
});

test("a wrong nested field or a shadowing binder changes the saved subject", async t => {
  const a = program(t, base);
  const copy = "let chosen = saved.stamp.label " + request.replace("saved.stamp.label", "chosen");
  inspect("proved", a, program(t, base.replace(request, copy)));
  for (const wrong of [
    copy.replace("= saved.stamp.label", "= other"),
    "let saved = other " + request.replace("saved.stamp.label", "saved"),
    request.replace("saved.stamp.label", "other"),
  ]) {
    const file = program(t, base.replace(request, wrong));
    inspect("unverified", a, file);
    assert.deepEqual((await execute(file)).requests, [[1, "Desk.find", "other"]]);
  }
  // Dropping this let would silently capture the old machine parameter.
  // The request stays the same and only the saved value changes.
  const save = base.replace("Sent terminal", "Sent(String) terminal")
    .replace("enter Sent", "enter Sent(other)").replace("state Sent {", "state Sent(key) {")
    .replace("Delivered(id)", "Delivered(key)");
  const before = program(t, save);
  const after = program(t, save.replace(request,
    "let other = saved.stamp.label " + request.replace("saved.stamp.label", "other")));
  inspect("unverified", before, after);
  assert.equal((await execute(before)).state.value, "other");
  assert.equal((await execute(after)).state.value, "A");

  const shadow = program(t, base.replace("ignore Refresh", "on Refresh(saved) => stay Open(saved)"));
  inspect("unverified", a, shadow);
  assert.equal((await execute(shadow)).state.value.stamp.label, "replacement");
});

test("entry restarts a timer, and timer or reply handlers can change recovery metadata", async t => {
  const a = program(t, base);
  const entered = program(t, base.replace("ignore Refresh", "on Refresh => enter Open(saved)"));
  inspect("unverified", a, entered);
  assert.equal((await execute(entered)).wake.dueAtMs, 8000);
  for (const [from, event, stay] of [
    ["on Expire => enter Closed", "Expire", "Open(saved)"],
    ["on Desk.find::TimedOut => enter Closed", "Desk.find::TimedOut", "Sent"],
  ]) {
    inspect("unverified", program(t, base.replace(from, "ignore " + event)),
      program(t, base.replace(from, "on " + event + " => stay " + stay)));
  }
  const deadStay = base.replace("on Expire => enter Closed",
    "on Expire => { if other == other { enter Closed } else { stay Open(saved) } }");
  inspect("unverified", a, program(t, deadStay));
});

test("helper validators, discarded arguments and reflexive arithmetic may trap", async t => {
  const a = program(t, base);
  for (const [decl, call, expected] of [
    ['type Nonempty = String where self != ""\nfn copy(x: Nonempty) -> String { x }',
      "copy(saved.stamp.label)", "RefinementError"],
    ["fn copy(x: String, y: Int) -> String { x }", "copy(saved.stamp.label, 1 / divisor)", "ArithmeticError"],
    ["fn copy(x: String, n: Int) -> String { let unused = 1 / n x }",
      "copy(saved.stamp.label, divisor)", "ArithmeticError"],
  ]) {
    const source = base.replace("machine Delivery", decl + "\nmachine Delivery")
      .replace(request, request.replace("saved.stamp.label", call));
    const file = program(t, source);
    inspect("unverified", a, file);
    await assert.rejects(execute(file, { value: "", divisor: 0 }), { name: expected });
  }
  // The selected continuation is the original decision. Only evaluating
  // this apparently reflexive comparison can distinguish the programs.
  for (const [decl, expr, divisor, name] of [
    ["", "1 / divisor", 0, "ArithmeticError"],
    ["fn natural(x: Nat) -> Nat { x }", "natural(divisor)", -1, "ProtocolError"],
  ]) {
    const trap = program(t, base.replace("machine Delivery", decl + "\nmachine Delivery")
      .replace("=> enter Delivered(id)",
        "=> { if " + expr + " == " + expr + " { enter Delivered(id) } else { stay Sent } }"));
    inspect("unverified", a, trap);
    await assert.rejects(execute(trap, { divisor }), { name });
  }
});

test("normalizing decisions cannot elide enforcement or hide another changed operation", async t => {
  const rule = "\ncontract { enforce requested on Desk.find(k) => k == order.stamp.label }";
  const a = program(t, base + rule);
  inspect("proved", a, program(t, rewrite + rule));
  const changed = program(t, rewrite + rule.replace("order.stamp.label", "other"));
  inspect("unverified", a, changed);
  inspect("proved", a, changed, "--decisions-only");
  await assert.rejects(execute(changed), { name: "ContractError" });
  inspect("unverified", a, program(t, rewrite.replace(">= saved.deadline", "> saved.deadline") + rule));
});

test("two read calls in reverse order change the subjects assigned to attempt IDs", async t => {
  const other = request.replace("saved.stamp.label", "other");
  const a = program(t, base.replace(request, request + "\n          " + other));
  const b = program(t, base.replace(request, other + "\n          " + request));
  inspect("unverified", a, b);
  assert.deepEqual((await execute(a)).requests, [[1, "Desk.find", "A"], [2, "Desk.find", "other"]]);
  assert.deepEqual((await execute(b)).requests, [[1, "Desk.find", "other"], [2, "Desk.find", "A"]]);
});

test("compare the helper inside a branch and reject any unmatched use outside it", async t => {
  const changed = base.replace("machine Delivery", "fn copy(x: String) -> String { x }\nmachine Delivery")
    .replace(request, request.replace("saved.stamp.label", "copy(other)"));
  const before = program(t, base), after = program(t, changed);
  const result = inspect("unverified", before, after);
  assert.equal(result.obligations[0].label, "Open on Submit");
  assert.equal(result.obligations[0].status, "model");
  assert.equal(result.obligations[0].bothDefined, true);
  assert.doesNotMatch(result.error, /E0101/);
  assert.deepEqual((await execute(before)).requests, [[1, "Desk.find", "A"]]);
  assert.deepEqual((await execute(after)).requests, [[1, "Desk.find", "other"]]);

  const outside = changed.replace("enter Delivered(id)", "enter Delivered(copy(id))");
  const proof = inspect("unverified", before, program(t, outside));
  assert.match(proof.error, /unmatched helper/);
  assert.doesNotMatch(proof.error, /E0101/);
});

const parcel = `Parcel { id: key, charge: total / parts }`;
const saved = "send Counter.price(box.id, box, timeout: 1s)";
const pricing = `module Dispatch
version 1
type Parcel { id: String, charge: Int }
event { Stage Return Price Replace(Parcel) }
external Counter {
  send readonly price(key: String, parcel: Parcel, timeout: Duration) -> Received | TimedOut
}
states v1 { Loading(Parcel) Ready(Parcel) Quoted terminal Done }
machine Dispatch(key: String, other: String, total: Int, parts: Int, fast: Bool) uses Counter {
  init() => {
    if fast { enter Ready(${parcel}) }
    else { let batch = ${parcel} enter Loading(batch) }
  }
  state Loading(bundle) {
    ignore Price, Replace, Return
    on Stage => enter Ready(bundle)
  }
  state Ready(box) {
    ignore Stage
    on Replace => stay Ready(box)
    on Return => enter Loading(box)
    on Price => {
      ${saved}
      enter Quoted
    }
  }
  state Quoted {
    ignore Price, Stage, Replace, Return
    on Counter.price::{Received | TimedOut} => enter Done
  }
}`;
const rebuilt = saved.replace("box.id, box", "key, " + parcel);

async function quote(file, fast = true, parts = 3) {
  const { bindings: { dispatchMachine } } = await compile(gamma, file);
  return quoteMachine(dispatchMachine, fast, parts, true);
}

async function quoteMachine(dispatchMachine, fast, parts, replace) {
  let now = 1;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
  const requests = [];
  const runner = createRunner(dispatchMachine, store, {
    execEmit: assert.fail,
    async execSend({ attemptId, kind, payload }) {
      requests.push([attemptId, kind, payload]);
      return { tag: "Received" };
    },
  });
  try {
    runner.create("one", { key: "ord", other: "alt", total: 20, parts, fast });
    const event = (kind, payload) => runner.dispatch("one", { kind, payload });
    if (!fast) event("Stage");
    for (let i = 0; i < 3; i++) {
      event("Return");
      event("Stage");
    }
    if (replace) event("Replace", { id: "new", charge: 15 });
    now = 19;
    event("Price");
    await runner.pump("one");
    assert.equal(runner.getState("one").state.tag, "Done");
    return requests;
  } finally { store.close(); }
}

test("every constructor agrees before a record traverses a retry cycle", async t => {
  const rule = "\ncontract { enforce subject on Counter.price(k, p) => k == key }";
  const a = program(t, pricing + rule);
  for (const send of [rebuilt, saved.replace("box.id", "key"), saved.replace(", box,", ", " + parcel + ",")]) {
    const b = program(t, pricing.replace(saved, send) + rule);
    const proof = inspect("proved", a, b);
    assert.deepEqual(proof.normalizations, ["the Ready record from immutable parameters"]);
    assert.equal(proof.commonDigest, inspect("proved", b, a).commonDigest);
    for (const fast of [true, false]) {
      assert.deepEqual(await quote(b, fast), [[1, "Counter.price", { key: "ord", parcel: { id: "ord", charge: 6 } }]]);
    }
    // The only division by zero happens before any record can be saved.
    await assert.rejects(quote(b, true, 0), { name: "ArithmeticError" });
  }
  for (const fast of [true, false]) {
    assert.deepEqual(await quote(a, fast), [[1, "Counter.price", { key: "ord", parcel: { id: "ord", charge: 6 } }]]);
  }
  await assert.rejects(quote(a, false, 0), { name: "ArithmeticError" });
  const changed = program(t, pricing.replace(saved, rebuilt) + rule.replace("== key", "== other"));
  inspect("unverified", a, changed);
  await assert.rejects(quote(changed), { name: "ContractError" });
});

test("a second constructor, changed expression, stay or shadowed name can change the request", async t => {
  for (const [source, send] of [
    [pricing.replace(parcel, parcel.replace("id: key", "id: other")), rebuilt],
    [pricing, rebuilt.replace("total / parts", "total / parts + 1")],
    [pricing.replace("charge: Int", "charge: Instant").replaceAll("total / parts", "now"),
     rebuilt.replace("total / parts", "now")],
    [pricing.replace("stay Ready(box)", "stay Ready(" + parcel.replace("key", "other") + ")"), rebuilt],
    [pricing.replace("on Replace =>", "on Replace(box) =>"), rebuilt],
    [pricing.replace(saved, "let key = other " + saved), rebuilt],
    [pricing.replace("if fast {", "if fast { let key = other"), rebuilt],
    [pricing.replace("if fast {", "let target = key if fast {")
      .replaceAll("id: key", "id: target").replace(saved, "let target = other " + saved),
     rebuilt.replaceAll("key", "target")],
  ]) {
    const a = program(t, source), b = program(t, source.replace(saved, send));
    assert.notDeepEqual(await quote(a), await quote(b));
    inspect("unverified", a, b);
  }
});

test("an old checkpoint need never have passed the constructor", async t => {
  const v2 = pricing.replace("version 1", "version 2").replace("machine Dispatch", `states v2 {
  Loading(Parcel) Ready(Parcel) Quoted terminal Done
}
migrate v1 -> v2 {
  Loading(p) => Loading(p)
  Ready(p) => Ready(p)
  Quoted => Quoted
  Done => Done
}
machine Dispatch`);
  const a = program(t, v2), b = program(t, v2.replace(saved, rebuilt));
  inspect("unverified", a, b);
  async function resume(file) {
    const { bindings: { dispatchMachine: m } } = await compile(gamma, file);
    const args = { key: "ord", other: "alt", total: 20, parts: 3, fast: true };
    const state = m.migrate(1, { tag: "Ready", value: { id: "old", charge: 99 } }, args);
    return m.step(state, { kind: "Price" }, () => 1, 5, args).outboxCmds[0].payload.parcel;
  }
  assert.deepEqual(await resume(a), { id: "old", charge: 99 });
  assert.deepEqual(await resume(b), { id: "ord", charge: 6 });
});

test("matching requests still leave a distinct entry decision visible", async t => {
  const a = program(t, pricing), b = program(t, pricing.replace("stay Ready(box)", "enter Ready(box)"));
  inspect("unverified", a, b);
  assert.deepEqual(await quote(a), await quote(b));
  async function entered(file) {
    const { bindings: { dispatchMachine: m } } = await compile(gamma, file);
    const args = { key: "ord", other: "alt", total: 20, parts: 3, fast: true };
    const state = m.init(args, () => 1, 0, args).nextState;
    return m.step(state, { kind: "Replace", payload: state.value }, () => 1, 1, args).entered;
  }
  assert.equal(await entered(a), false);
  assert.equal(await entered(b), true);
});

test("two initial writers, a possible correction and one recomputed price", async t => {
  const values = [parcel, parcel.replace("id: key", "id: other"), parcel.replace("total / parts", "total / parts + 1")];
  const updates = [...values, "box", "given"];
  const expected = [{ id: "ord", charge: 6 }, { id: "alt", charge: 6 }, { id: "ord", charge: 7 },
    null, { id: "new", charge: 15 }];
  let proved = 0, different = 0, histories = 0, differences = 0;
  async function schedules(file, fastWriter, slowWriter, correction, direct) {
    const { bindings: { dispatchMachine } } = await compile(gamma, file);
    const results = [];
    for (const fast of [true, false]) for (const replace of [false, true]) {
      const first = fast ? fastWriter : slowWriter;
      const result = expected[direct ?? (replace && correction !== 3 ? correction : first)];
      const requests = await quoteMachine(dispatchMachine, fast, 3, replace);
      assert.deepEqual(requests, [[1, "Counter.price", { key: result.id, parcel: result }]]);
      results.push(requests);
      histories++;
    }
    return results;
  }
  for (const i of values.keys()) for (const j of values.keys()) for (const k of updates.keys()) {
    const source = pricing.replace("enter Ready(" + parcel + ")", "enter Ready(" + values[i] + ")")
      .replace("let batch = " + parcel, "let batch = " + values[j])
      .replace("on Replace => stay Ready(box)", "on Replace(given) => stay Ready(" + updates[k] + ")");
    const base = program(t, source);
    const earlier = await schedules(base, i, j, k);
    for (const v of values.keys()) {
      const send = saved.replace("box.id, box", (v === 1 ? "other" : "key") + ", " + values[v]);
      const file = program(t, source.replace(saved, send));
      const later = await schedules(file, i, j, k, v);
      const changed = later.filter((r, index) => !isDeepStrictEqual(r, earlier[index])).length;
      const holds = i === v && j === v && (k === 3 || k === v);
      assert.equal(!changed, holds);
      inspect(holds ? "proved" : "unverified", base, file);
      if (holds) proved++;
      else different++;
      differences += changed;
    }
  }
  assert.deepEqual({ proved, different, histories, differences },
    { proved: 6, different: 129, histories: 720, differences: 378 });
});
