// Independent checks of the proof-only rewrites against unmodified generated code.
import { test } from "node:test";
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

test("a new helper still needed after comparison is a proof limit, both originals are valid", t => {
  const changed = base.replace("machine Delivery", "fn copy(x: String) -> String { x }\nmachine Delivery")
    .replace(request, request.replace("saved.stamp.label", "copy(other)"));
  const proof = inspect("unverified", program(t, base), program(t, changed));
  assert.match(proof.error, /unmatched helper/);
  assert.doesNotMatch(proof.error, /E0101/);
});
