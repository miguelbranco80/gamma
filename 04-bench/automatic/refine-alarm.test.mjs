// Whole decisions on alarms and extractions of record helpers.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };
const original = `module Depot
version 1
type Qty = Nat where self <= 1000000
type Bin { sequence: Nat, small: Qty, large: Qty }
type Stock { east: Bin, west: Bin, open: Bool }
type Order { vehicle: String, pieces: Nat }
event { Count(Bin) }
external Yard {
  send load(order: Order, timeout: Duration) -> Filed | TimedOut | UncertainCrash
}
states v1 { Packing(Stock) Loading(Order) terminal Empty terminal Closed }
machine Depot(van: String, truck: String) uses Yard {
  init(stock: Stock) => enter Packing(stock)
  state Packing(s) after 8ms => Seal {
    on Count(x) => {
      if s.open && x.sequence > s.west.sequence {
        stay Packing(s with { west: x })
      } else { stay Packing(s) }
    }
    on Seal => {
      let small = s.east.small + s.west.small
      let large = s.east.large + s.west.large
      let count = small + large
      if count > 0 {
        let chosen = if large > small { truck } else { van }
        let order = Order { vehicle: chosen, pieces: count }
        send Yard.load(order, timeout: 20ms)
        enter Loading(order)
      } else { enter Empty }
    }
  }
  state Loading(order) {
    ignore Count
    on Yard.load::{Filed | TimedOut | UncertainCrash} => enter Closed
  }
}
`;
const order = original.replace("large > small { truck } else { van }", "small >= large { van } else { truck }");
const sum = original.replace("small + large", "(s.east.small + s.east.large) + (s.west.small + s.west.large)");
const extraction = original.replace("event {", `fn newer(old: Bin, fresh: Bin) -> Bin {
  if fresh.sequence > old.sequence { fresh } else { old }
}
event {`).replace("s.open && x.sequence > s.west.sequence", "s.open")
  .replace("west: x", "west: newer(s.west, x)");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-whole-alarm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  return text => {
    const path = join(dir, ++n + ".gamma");
    writeFileSync(path, text);
    execFileSync(gamma, ["check", path]);
    return path;
  };
}

// Always check extraction and inlining. A countermodel on a handler
// is evidence against this proof, independent of state reachability.
function check(a, b, expected, event, bothDefined) {
  for (const files of [[a, b], [b, a]]) {
    const r = spawnSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20_000 });
    assert.ifError(r.error);
    assert.equal(r.status, expected === "proved" ? 0 : 2, r.stdout + r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(result.status, expected);
    assert.equal(result.enforcement, "included");
    if (!event) continue;
    const q = result.obligations.find(o => o.kind === "reaction" && o.label === "Packing on " + event);
    assert.equal(q?.status, expected === "proved" ? "proved" : "model", r.stdout);
    if (bothDefined !== undefined) assert.equal(q.bothDefined, bothDefined);
  }
}

const bin = (small, large, sequence = 1) => ({ small, large, sequence });
const stock = (east, west, open = true) => ({ east, west, open });
const ctx = { van: "A", truck: "B" };
const tick = { kind: "Seal", timerId: 1, payload: { at: 8 } };
const machine = async path => (await compile(gamma, path)).bindings.depotMachine;

test("reversing a choice or summing by bin preserves every saved field and command", solver, async t => {
  const file = fixture(t), base = file(original), variants = [base, file(order), file(sum)];
  for (const v of variants.slice(1)) check(base, v, "proved", "Seal");
  const machines = await Promise.all(variants.map(machine));
  const sizes = [0, 1, 999999, 1000000];
  const bins = sizes.flatMap(x => sizes.map(y => bin(x, y)));
  for (const east of bins) for (const west of bins) {
    const value = stock(east, west);
    const pieces = east.small + east.large + west.small + west.large;
    const large = east.large + west.large;
    const vehicle = 2 * large > pieces ? "B" : "A";
    for (const m of machines) {
      const state = { tag: "Packing", value };
      m.protocol.state(1, state);
      const result = m.step(state, tick, () => 4, 11, ctx);
      m.protocol.decision(1, result, ctx);
      const expected = { vehicle, pieces };
      assert.deepEqual(result.nextState, pieces ? { tag: "Loading", value: expected } : { tag: "Empty" });
      assert.deepEqual(result.outboxCmds.map(c => c.payload), pieces ? [{ order: expected }] : []);
    }
  }
});

test("a different tie winner, cutoff, timer, payload or command timeout cannot pass", solver, t => {
  const file = fixture(t), base = file(original);
  for (const text of [
    order.replace("small >= large", "small > large"),
    original.replace("count > 0", "count > 1"),
    original.replace("count > 0", "count > 0 && now <= 8"),
    original.replace("pieces: count", "pieces: large"),
    original.replace("timeout: 20ms", "timeout: 21ms"),
  ]) check(base, file(text), "unverified", "Seal", true);
  check(base, file(order.replace("after 8ms", "after 9ms")), "unverified");
});

test("each intermediate sum must fit even when the final formula is unchanged", solver, async t => {
  const file = fixture(t);
  const overflow = original.replace("small + large", "(small + 1 - 1) + large");
  const unbounded = text => text.replace("type Qty = Nat where self <= 1000000", "type Qty = Nat");
  check(file(original), file(overflow), "proved", "Seal");
  const a = file(unbounded(original)), b = file(unbounded(overflow));
  check(a, b, "unverified", "Seal", false);
  const value = stock(bin(Number.MAX_SAFE_INTEGER, 0), bin(0, 0));
  const run = m => m.step({ tag: "Packing", value }, tick, () => 4, 11, ctx);
  assert.equal(run(await machine(a)).outboxCmds[0].payload.order.pieces, Number.MAX_SAFE_INTEGER);
  const bad = await machine(b);
  assert.throws(() => run(bad), { name: "ArithmeticError" });
});

async function deliver(app, initial, counted) {
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
  const sent = [];
  const runner = createRunner(app, store, {
    async execSend(c) { sent.push(c.payload.order); return { tag: "Filed" }; }
  });
  try {
    runner.create("x", { ...ctx, stock: initial });
    now = 5;
    runner.dispatch("x", { kind: "Count", payload: counted });
    const state = runner.getState("x").state;
    const due = runner.wake("x").dueAtMs;
    now = 11;
    await runner.pump("x");
    return { state, due, sent, final: runner.getState("x").state.tag };
  } finally { store.close(); }
}

test("a new record helper must preserve late, earlier and repeated counts and the original alarm", solver, async t => {
  const file = fixture(t), base = file(original), named = file(extraction);
  check(base, named, "proved", "Count");
  const west = bin(3, 1, 4), east = bin(0, 1);
  for (const app of await Promise.all([machine(base), machine(named)])) {
    for (const open of [true, false]) for (const seq of [3, 4, 5]) {
      const fresh = bin(0, 2, seq), use = open && seq > 4;
      const value = stock(east, use ? fresh : west, open);
      const result = await deliver(app, stock(east, west, open), fresh);
      assert.deepEqual(result, {
        state: { tag: "Packing", value }, due: 8, final: "Closed",
        sent: [use ? { vehicle: "B", pieces: 3 } : { vehicle: "A", pieces: 5 }]
      });
    }
  }
  const repeat = file(extraction.replace("fresh.sequence > old.sequence", "fresh.sequence >= old.sequence"));
  const reset = file(extraction.replace("stay Packing(s with", "enter Packing(s with"));
  for (const f of [repeat, reset]) check(base, f, "unverified", "Count", true);
  const initial = stock(east, west);
  assert.deepEqual((await deliver(await machine(repeat), initial, bin(0, 2, 4))).sent, [{ vehicle: "B", pieces: 3 }]);
  const delayed = await deliver(await machine(reset), initial, bin(0, 2, 5));
  assert.equal(delayed.due, 13);
  assert.deepEqual(delayed.sent, []);
});

test("extracted helpers retain argument validation, eager failures and enforcement", solver, async t => {
  const file = fixture(t), base = file(original);
  const checked = file(extraction.replace("fresh: Bin)", "fresh: Bin, seq: Qty)")
    .replace("newer(s.west, x)", "newer(s.west, x, x.sequence)"));
  const crash = file(extraction.replace("if fresh.sequence", "let unused = 1 / fresh.sequence if fresh.sequence"));
  for (const f of [checked, crash]) check(base, f, "unverified", "Count", false);
  const empty = stock(bin(0, 0), bin(0, 0));
  await assert.rejects(deliver(await machine(checked), empty, bin(0, 0, 1000001)), { name: "RefinementError" });
  await assert.rejects(deliver(await machine(crash), empty, bin(0, 0, 0)), { name: "ArithmeticError" });

  const accepted = "\ncontract { enforce size on Yard.load(order) => order.pieces <= 5 }";
  const restricted = accepted.replace("<= 5", "< 5");
  const a = file(original + accepted), b = file(extraction + restricted);
  check(a, file(extraction + accepted), "proved", "Count");
  check(a, b, "unverified");
  const five = bin(5, 0, 2);
  assert.deepEqual((await deliver(await machine(a), empty, five)).sent, [{ vehicle: "A", pieces: 5 }]);
  await assert.rejects(deliver(await machine(b), empty, five), { name: "ContractError" });
});

test("a proved helper extraction cannot hide a second edit on the alarm", solver, t => {
  const file = fixture(t), base = file(original);
  const signs = [[">=", (a, b) => a >= b], [">", (a, b) => a > b]];
  const pairs = [[0, 1], [1, 1], [1, 0]];
  for (const [prior, keep] of signs) for (const [small, van] of signs) {
    for (const last of ["west.large", "east.large"]) {
      const parts = ["west.small", "east.large", "east.small", last];
      const sum = parts.map(key => "s." + key);
      const text = extraction
        .replace("fresh.sequence > old.sequence { fresh } else { old }",
          "old.sequence " + prior + " fresh.sequence { old } else { fresh }")
        .replace("large > small { truck } else { van }", "small " + small + " large { van } else { truck }")
        .replace("small + large", "(" + sum[0] + " + " + sum[1] + ") + (" + sum[2] + " + " + sum[3] + ")");
      // Three orderings exhaust the two comparisons. Four distinct fields
      // give each piece coefficient one, independent of addition order.
      const countOK = pairs.every(([old, fresh]) => keep(old, fresh) === !(fresh > old));
      const sealOK = pairs.every(([a, b]) => van(a, b) === !(b > a)) && new Set(parts).size === 4;
      const proved = countOK && sealOK;
      check(base, file(text), proved ? "proved" : "unverified", countOK ? "Seal" : "Count",
        proved ? undefined : true);
    }
  }
});
