// node --test 04-bench/automatic/refine-structured.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };
const high = Number.MAX_SAFE_INTEGER;
const none = { tag: "None" };
const some = value => ({ tag: "Some", value });

function app(t, type, body, extra = "", withRack = false) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-sort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sort.gamma");
  writeFileSync(path, `module Sort
version 1
type Place { zone: String, slot: Nat }
type Parcel { place: Place, code: String, priority: Nat, tracked: Bool }
type Rack { place: Place, waiting: Option<Parcel> }
type Positive = Nat where self > 0
type Label { serial: Positive }
type Empty = Nat where self < 0
${extra}
fn choose(item: ${type}${withRack ? ", shelf: Rack" : ""}) -> ${type} {
  ${body}
}
event { Add(${type}) }
states v1 { Open terminal Packed(${type}) }
machine Sort(${withRack ? "rack: Rack" : ""}) {
  init() => enter Open
  state Open {
    on Add(data) => enter Packed(choose(data${withRack ? ", rack" : ""}))
  }
}`);
  const check = spawnSync(gamma, ["check", path], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return path;
}

function compare(a, b, status, options = {}) {
  for (const [i, pair] of [[a, b], [b, a]].entries()) {
    const out = join(a, "..", "proof-" + i);
    const run = spawnSync(gamma, ["refine", ...pair, "--json", ...(options.replay ? ["--out", out] : [])],
      { encoding: "utf8", timeout: 20_000 });
    assert.ifError(run.error);
    assert.equal(run.status, status === "proved" ? 0 : 2, run.stdout + run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.status, status);
    const [item] = report.obligations;
    if (options.model !== undefined) {
      assert.equal(item?.status, "model", run.stdout);
      assert.equal(item.bothDefined, options.model, run.stdout);
    }
    if (options.gap) assert.match(report.error, options.gap);
    if (status !== "proved") continue;
    if (options.structural) {
      assert.ok(report.normalizations.includes(options.structural));
      assert.deepEqual(report.obligations, []);
      continue;
    }
    assert.deepEqual(report.obligations.map(o => [o.label, o.status]), [["choose", "proved"]]);
    if (options.replay) {
      const script = readFileSync(join(out, item.file), "utf8");
      const z3 = spawnSync("z3", ["-in", "-smt2"], { input: script, encoding: "utf8" });
      assert.equal(z3.stdout.trim(), "sat\nunsat");
    }
  }
}

async function open(t, path) {
  const { bindings: { sortMachine } } = await compile(gamma, path);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  t.after(() => store.close());
  const run = createRunner(sortMachine, store, { execSend: assert.fail, execEmit: assert.fail });
  let index = 0;
  return (payload, args = {}) => {
    const id = String(++index);
    run.create(id, args);
    try { run.dispatch(id, { kind: "Add", payload }); }
    catch (error) {
      assert.equal(run.getState(id).state.tag, "Open");
      throw error;
    }
    return run.getState(id).state.value;
  };
}

const place = { zone: "β", slot: high };
const parcel = { place, code: "west", priority: high, tracked: true };
const old = { ...parcel, code: "east" };

test("a record alias checks the whole input and the returned record", solver, async t => {
  const choose = body => app(t, "Range", body, `
type Ends { low: Nat, high: Nat, note: String }
type Range = Ends where self.low < self.high`);
  const original = choose("item");
  // Equality depends on a relation between the two fields, not just
  // their individual domains. Even an unused field must be preserved.
  const rewrite = choose('if item.high > item.low { item } else { item with { note: "" } }');
  const changed = choose('if item.high > item.low + 1 { item } else { item with { note: "" } }');
  const invalid = choose("item with { low: item.high }");
  compare(original, rewrite, "proved", { replay: true });
  compare(original, changed, "unverified", { model: true });
  compare(original, invalid, "unverified", { model: false });
  const input = { low: 8, high: 9, note: "fragile" };
  for (const path of [original, rewrite]) assert.deepEqual((await open(t, path))(input), input);
  assert.deepEqual((await open(t, changed))(input), { ...input, note: "" });
  const reject = await open(t, invalid);
  assert.throws(() => reject(input), { name: "RefinementError" });
  const empty = body => app(t, "Impossible", body, `
type Ends { low: Nat, high: Nat }
type Impossible = Ends where self.low < self.high && self.low >= self.high`);
  compare(empty("item"), empty("item with { low: 0 }"), "unverified", { gap: /nonempty domain/ });
});

test("an optional record crosses a nested helper with a tie and a full record comparison", solver, async t => {
  const choose = body => app(t, "Option<Parcel>", body, `
fn first(x: Parcel, shelf: Rack) -> Bool {
  match shelf.waiting { None => true Some(y) => x.priority >= y.priority }
}`, true);
  const a = choose(`match item {
    None => shelf.waiting
    Some(x) => if x.place == shelf.place && first(x, shelf) { item } else { shelf.waiting }
  }`);
  const rewrite = `match item {
    Some(x) => if x.place.zone != shelf.place.zone || x.place.slot != shelf.place.slot {
      shelf.waiting
    } else {
      match shelf.waiting {
        Some(y) => if y.priority > x.priority { Some(y) } else { Some(x) }
        None => Some(x)
      }
    }
    None => shelf.waiting
  }`;
  const b = choose(rewrite), missed = choose(rewrite.replace(" || x.place.slot != shelf.place.slot", ""));
  const tied = choose(rewrite.replace("y.priority >", "y.priority >="));
  compare(a, b, "proved", { replay: true });
  for (const changed of [missed, tied]) compare(a, changed, "unverified", { model: true });
  const [before, after, missing, tie] = await Promise.all([a, b, missed, tied].map(p => open(t, p)));
  for (const slot of [0, high]) for (const waiting of [none, some(old)]) {
    const rack = { place: { ...place, slot }, waiting };
    for (const item of [none, some(parcel)]) {
      const expected = slot === high && item.tag === "Some" ? item : waiting;
      for (const run of [before, after]) assert.deepEqual(run(item, { rack }), expected);
    }
    if (slot === 0) assert.deepEqual(missing(some(parcel), { rack }), some(parcel));
    if (waiting.tag === "Some") assert.deepEqual(tie(some(parcel), { rack }), waiting);
  }
});

test("nested tags, shadowing, selected data and impossible inactive slots", solver, async t => {
  const route = body => app(t, "Result<Option<Parcel>, String>", body);
  const rewrite = `match item {
    Err(text) => Err(text)
    Ok(item) => match item {
      None => Ok(None)
      Some(item) => Ok(Some(item with { priority: item.priority + 0 }))
    }
  }`;
  const a = route("item"), b = route(rewrite);
  compare(a, b, "proved");
  for (const [needle, wrong] of [
    ["=> Err(text)", '=> Err("")'], ["Ok(None)", 'Err("")'], ["priority: item.priority + 0", "tracked: false"],
  ]) {
    compare(a, route(rewrite.replace(needle, wrong)), "unverified", { model: true });
  }
  for (const file of [a, b]) {
    const send = await open(t, file);
    for (const input of [{ tag: "Err", value: "lost" }, { tag: "Ok", value: none }, { tag: "Ok", value: some(parcel) }])
      assert.deepEqual(send(input), input);
  }
  const hidden = body => app(t, "Option<Empty>", body);
  compare(hidden("item"), hidden("None"), "proved");
  compare(hidden("item"), hidden("Some(0)"), "unverified", { model: false });
  const empty = body => app(t, "Bare", body, "type Bare { slot: Empty }");
  compare(empty("item"), empty("Bare { slot: item.slot + 0 }"), "unverified", { gap: /nonempty domain/ });
});

test("None hides the inner tag, but two present results still distinguish Ok and Err", solver, async t => {
  const route = body => app(t, "Option<Result<Parcel, Bool>>", `match item {
    None => None
    Some(raw) => match raw { Err(e) => None Ok(x) => ${body} }
  }`);
  const a = route("if x.tracked { Some(Ok(x)) } else { None }");
  const b = route("if !x.tracked { None } else { Some(Ok(x)) }");
  // Swapping an explicitly negated branch is now structural. Keep an
  // independent nested-tag solver control and replay both emitted scripts.
  const c = route("if x.tracked == false { None } else { Some(Ok(x)) }");
  const bad = route("if x.tracked { Some(Err(false)) } else { None }");
  compare(a, b, "proved", { structural: "a negated test with swapped branches" });
  compare(a, c, "proved", { replay: true });
  compare(a, bad, "unverified", { model: true });
  const input = some({ tag: "Ok", value: parcel });
  for (const file of [a, b, c, bad]) {
    const dispatch = await open(t, file);
    assert.deepEqual(dispatch(input), file === bad ? some({ tag: "Err", value: false }) : input);
    assert.deepEqual(dispatch(some({ tag: "Ok", value: { ...parcel, tracked: false } })), none);
  }
});

test("discarded arguments and nested validations must still succeed", solver, async t => {
  const route = expr => app(t, "Option<Parcel>", `match item {
    None => None
    Some(x) => if true { let unused = ${expr} Some(x) } else { None }
  }`, `
fn label(n: Nat) -> Label { Label { serial: n } }
fn ignore(value: Option<Label>) -> Bool { true }`);
  const plain = route("true");
  compare(plain, route("if x.priority == 0 { true } else { ignore(Some(label(x.priority))) }"), "proved");
  for (const [work, priority, name] of [
    ["x.priority + 1", high, "ArithmeticError"],
    ["9 / x.priority", 0, "ArithmeticError"],
    ["ignore(Some(Label { serial: x.priority }))", 0, "RefinementError"],
    ["ignore(Some(label(x.priority)))", 0, "RefinementError"],
    ["ignore(Some(label(x.priority - 1)))", 0, "ProtocolError"],
  ]) {
    const wrong = route(work);
    compare(plain, wrong, "unverified", { model: false });
    const send = await open(t, wrong);
    assert.deepEqual(send(none), none);
    assert.throws(() => send(some({ ...parcel, priority })), { name });
  }
  compare(plain, route("x.code + x.code"), "unverified", { gap: /Generic helper parameter/ });
});

test("late fields and unsupported members cannot disappear when flattening", solver, async t => {
  const numbers = n => Array.from({ length: n }, (_, i) => "s" + i + ": Nat").join(", ");
  const fits = body => app(t, "Box", body, "type Box { " + numbers(64) + " }");
  const a = fits("item"), wrong = fits("item with { s63: 1 }");
  compare(a, fits("item with { s63: item.s63 + 0 }"), "proved");
  compare(a, wrong, "unverified", { model: true });
  const input = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ["s" + i, i]));
  assert.deepEqual((await open(t, a))(input), input);
  assert.deepEqual((await open(t, wrong))(input), { ...input, s63: 1 });
  for (const fields of [
    numbers(70),
    "names: List<String>, s69: Nat",
  ]) {
    const wide = expr => app(t, "Box", expr, "type Box { " + fields + " }");
    compare(wide("item"), wide("item with { s69: 1 }"), "unverified");
  }
});
