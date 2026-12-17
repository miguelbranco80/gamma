// node --test 04-bench/automatic/refine-nested.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };
const route = "if label.longest <= limit { enter Standard(label) } else { enter Oversize(label) }";
const reverse = "if label.longest > limit { enter Oversize(label) } else { enter Standard(label) }";

// Even an unchanged, effectful conditional must remain in the checked program.
// The public view deliberately omits the seal, dimensions and optional stamp.
const source = `module Dock
version 1
type Code = String where self != ""
type Depth = Nat where self > 0
type Parcel { seal: Code, width: Nat, depth: Nat, stamp: Option<Nat> }
type Label { seal: Code, longest: Nat, stamp: Option<Nat> }
fn wider(a: Nat, b: Nat) -> Nat { if a > b { a } else { b } }
fn validate(n: Depth) -> Nat { n }
event { Cancel }
external Scale {
  send readonly measure(seal: Code, timeout: Duration) -> Weighed(Parcel) | TimedOut
  emit routed(seal: Code)
}
states v1 { Awaiting(Code) terminal Standard(Label) terminal Oversize(Label) terminal Rejected(Code) }
machine Dock(limit: Nat) uses Scale {
  init(seal: Code) => { send Scale.measure(seal, timeout: 2s) enter Awaiting(seal) }
  state Awaiting(saved) {
    on Cancel => if limit == 0 { emit Scale.routed(saved) enter Rejected(saved) } else { stay Awaiting(saved) }
    on Scale.measure::Weighed(p) => {
      if p.seal == saved {
        let label = Label { seal: saved, longest: wider(p.width, p.depth), stamp: p.stamp }
        ${route}
      } else { enter Rejected(saved) }
    }
    on Scale.measure::TimedOut => enter Rejected(saved)
  }
}
view v1 -> String {
  Awaiting => "measuring"
  Standard => "bin"
  Oversize => "truck"
  Rejected => "hold"
}
contract { enforce capacity on Scale.measure(s) => limit <= 100 }`;
const copied = source.replace("seal: saved", "seal: p.seal");
const inverted = source.replace(route, reverse);

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-dock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(t, text) {
  const path = join(scratch(t), "dock.gamma");
  writeFileSync(path, text);
  const checked = spawnSync(gamma, ["check", path], { encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  return path;
}

function checkPair(t, a, b, status, defined) {
  for (const pair of [[a, b], [b, a]]) {
    const out = join(scratch(t), "proof");
    const r = spawnSync(gamma, ["refine", ...pair, "--json", "--out", out], { encoding: "utf8", timeout: 20000 });
    assert.ifError(r.error);
    const result = JSON.parse(r.stdout);
    const proved = status === "proved";
    assert.equal(r.status, proved ? 0 : 2, r.stdout + r.stderr);
    assert.equal(result.status, status, r.stdout);
    assert.deepEqual(result.proven, proved ? ["freshDecisionEquivalence"] : []);
    assert.equal(result.enforcement, "included");
    if (proved || defined !== undefined) {
      assert.deepEqual(result.obligations.map(o => [o.kind, o.label, o.status]),
        [["reaction", "Awaiting on Scale.measure::Weighed", proved ? "proved" : "model"]]);
      const [proof] = result.obligations;
      assert.equal(proof.bothDefined, defined);
      const input = readFileSync(join(out, proof.file), "utf8");
      assert.equal(hash(input), proof.digest);
      const z3 = spawnSync("z3", ["-in", "-smt2"], { input, encoding: "utf8", timeout: 10000 });
      assert.equal(z3.status, 0, z3.stderr);
      assert.equal(z3.stdout.trim(), proved ? "sat\nunsat" : "sat\nsat");
    }
  }
}

const stamp = { tag: "Some", value: 0 }, none = { tag: "None" };
const edge = { seal: "box", width: 5, depth: 2, stamp };
const widest = { seal: "box", width: Number.MAX_SAFE_INTEGER, depth: 3, stamp: none };
const wrong = { ...edge, seal: "other" };
const zero = { seal: "box", width: 0, depth: 0, stamp: none };

async function ship(path, parcel) {
  const { bindings: { dockMachine, dockViews } } = await compile(gamma, path);
  const store = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 0, bootId: "one" });
  const calls = [], log = [];
  const runner = createRunner(dockMachine, store, {
    async execSend({ kind, payload, timeoutMs }) {
      calls.push([kind, payload, timeoutMs]);
      return { tag: "Weighed", value: parcel };
    },
    execEmit(event) { log.push(event); },
  });
  try {
    runner.create("one", { seal: "box", limit: 5 });
    await runner.pump("one");
    assert.deepEqual(calls, [["Scale.measure", { seal: "box" }, 2000]]);
    const state = runner.getState("one").state;
    return { lane: dockViews.v1(state), state, log };
  } finally { store.close(); }
}

test("a matching seal permits a reply copy and a reversed inner choice with full saved labels", solver, async t => {
  const before = file(t, source);
  const files = [before];
  const saved = source.replace("Standard(label)", "Standard(label with { seal: p.seal })");
  for (const text of [copied, inverted, saved, copied.replace(route, reverse)]) {
    const after = file(t, text);
    checkPair(t, before, after, "proved");
    files.push(after);
  }
  for (const path of files) {
    for (const [parcel, lane, tag, longest, mark] of [
      [edge, "bin", "Standard", 5, stamp],
      [zero, "bin", "Standard", 0, none],
      [{ ...edge, depth: 6 }, "truck", "Oversize", 6, stamp],
      [widest, "truck", "Oversize", Number.MAX_SAFE_INTEGER, none],
    ]) {
      assert.deepEqual(await ship(path, parcel), {
        lane, state: { tag, value: { seal: "box", longest, stamp: mark } }, log: [],
      });
    }
    assert.deepEqual(await ship(path, wrong), { lane: "hold", state: { tag: "Rejected", value: "box" }, log: [] });
  }
});

test("thresholds, off-path copies, hidden stamps, checked locals, effects and guards stay observable", solver, async t => {
  const before = file(t, source);
  function reject(text, defined) {
    const after = file(t, text);
    checkPair(t, before, after, "unverified", defined);
    return after;
  }
  const boundary = reject(inverted.replace("longest > limit", "longest >= limit"), true);
  assert.equal((await ship(boundary, edge)).lane, "truck");
  const unsafeCopy = reject(source.replace("else { enter Rejected(saved)", "else { enter Rejected(p.seal)"), true);
  assert.equal((await ship(unsafeCopy, wrong)).state.value, "other");
  const erased = reject(copied.replace("stamp: p.stamp", "stamp: None"), true);
  assert.deepEqual((await ship(erased, edge)).state.value.stamp, none);
  const checked = reject(copied.replace("let label", "let unused = validate(p.depth) let label"), false);
  await assert.rejects(ship(checked, zero), { name: "RefinementError" });
  const overflow = reject(inverted.replace("let label", "let unused = p.width + 1 let label"), false);
  await assert.rejects(ship(overflow, widest), { name: "ArithmeticError" });
  const logged = reject(inverted.replace("enter Standard", "emit Scale.routed(saved) enter Standard"));
  assert.deepEqual((await ship(logged, edge)).log, [{ kind: "Scale.routed", payload: { seal: "box" } }]);
  const guarded = reject(copied.replace("limit <= 100", "limit < 5"));
  await assert.rejects(ship(guarded, edge), { name: "ContractError" });
});
