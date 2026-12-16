// Optional exhaustive check. Node 24, Z3 on PATH, npm run build:compiler
// node 04-bench/automatic/refine-error-matrix.mjs
// node 04-bench/automatic/refine-error-matrix.mjs --nested
// node 04-bench/automatic/refine-error-matrix.mjs --order
// Use the generated public methods as the oracle. No solver term, search
// example or predicted failure enters the choice of inputs or replies.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const domain = [-0, 0, 1, 2];
const max = "9007199254740991";
const [mode] = process.argv.slice(2);
assert.ok(process.argv.length <= 3 && [undefined, "--nested", "--order"].includes(mode));
const order = mode === "--order", nested = mode === "--nested";
const helpers = order ? [
  "Int { p }",
  "Int { if p == 0 || checked(p) > 0 { 12 / p } else { p } }",
  "Int { if p != 0 || checked(p) > 0 { p } else { p } }",
  "Int { if p == 0 && other(p) > 0 { p } else { p } }",
  "Int { if p != 0 && other(p) > 0 { p } else { checked(p) } }",
  "Int { if p == 0 { checked(p) } else { 12 / (p - 1) } }",
  "Int { if p == 0 { other(p) } else { 12 / (p - 1) } }",
  "Int { let spare = p let denom = spare - 1 12 / denom }",
  "Int { let spare = checked(p) let bad = other(p) 12 / p }",
  "Int { let spare = 12 / p let bad = other(p) checked(p) }",
  "Int { let a = p let b = 2 - a let c = two(1, b) 12 / c }",
  "Int { two(p, 2 - p) }",
  "Int { two(p, 12 / p) }",
  "Int { two(checked(p), 12 / p) }",
  "Int { two(12 / p, other(p)) }",
  "Int { two(p, checked(p)) }",
  "Int { two(checked(p), other(p)) }",
  "Int { two(other(p), checked(p)) }",
  "Int { p + (12 / p) }",
  "Int { other(p) + (12 / p) }",
  "Int { (12 / p) + other(p) }",
  "Int { if p == 2 { two(p, 2 - p) } else { 12 / p } }",
] : nested ? [
  "Int { p }",
  "Int { checked(p) / p }",
  "Int { 12 / p }",
  "Positive { p }",
  "Other { p }",
  "Int { first(p, 12 / p) }",
  "Int { first(checked(p), 12 / p) }",
  "Int { first(p, other(p)) }",
  "Int { first(other(p), checked(p)) }",
  "Int { first(12 / p, checked(p)) }",
  "Int { first(p, if p == 0 { 12 / p } else { p }) }",
  "Int { if p != 0 && checked(p) > 0 { p } else { 12 / p } }",
  "Int { if checked(p) > 0 { p } else { 12 / p } }",
  "Int { if 12 / p == 0 { p } else { checked(p) } }",
  "Int { let bad = 12 / p let next = checked(p) next }",
  "Int { let bad = checked(p) let next = 12 / p next }",
  "Int { let bad = first(p, 12 / p) let next = checked(p) next }",
  "Positive { if p > 0 { p } else { other(p) } }",
  "Positive { if p > 0 { p } else { 12 / p } }",
  "Int { -checked(p) }",
  "Duration { p - 1 }",
  "Nat { p - 2 }",
] : [
  "Int { p }",
  "Int { 12 / p }",
  "Int { 12 / (p - 1) }",
  `Int { (${max} + p) / p }`,
  "Int { checked(p) / p }",
  "Int { ignore(12 / p, p) }",
  "Int { let unused = checked(p) 12 / p }",
  `Int { ${max} * p }`,
  `Int { (${max} + p) * p }`,
  `Int { ${max} + p }`,
  `Int { (0 - ${max}) - p }`,
  "Positive { p }",
  "Positive { p + 0 }",
  "Positive { 2 - p }",
  "Positive { p - 1 }",
  "Other { p }",
  "Unit { p }",
  "Nat { p - 1 }",
  "Nat { p - 1 }", // Same body in a different helper changes the error path.
  "Positive { 12 / p }",
  "Positive { p / (2 - p) }",
  "Positive { checked(p) }",
];

function source(i, j, moved) {
  const functions = [...new Set([i, j])].map(k => `fn f${k}(p: Size) -> ${helpers[k]}`);
  const right = `f${j}(bound)`;
  const extras = nested || order
    ? "fn first(n: Positive, ignored: Int) -> Int { n }\nfn other(n: Other) -> Int { n }"
    : "fn ignore(x: Int, y: Int) -> Int { y }";
  return `module Order
version 1
type Size = Nat where self <= 2
type Positive = Nat where self > 0
type Other = Nat where self > 0
type Unit = Nat where self == 1
fn checked(n: Positive) -> Int { n }
${order ? "fn two(a: Positive, b: Other) -> Int { b }\n" : ""}${extras}
${functions.join("\n")}
event { Submit(Size) }
states v1 { Ready terminal Below terminal AboveOrEqual }
machine Order(bound: Size) {
  init() => enter Ready
  state Ready { on Submit(value) => {
    ${moved ? "let selected = " + right : ""}
    if f${i}(value) < ${moved ? "selected" : right} { enter Below } else { enter AboveOrEqual }
  } }
}`;
}

function observe(call) {
  try { return { result: call() }; }
  catch (e) {
    assert.ok(["ArithmeticError", "RefinementError", "ProtocolError"].includes(e.name), e);
    const { name, message, operator, value, predicate, typeName, path } = e;
    return { name, message, operator, value, predicate, typeName, path };
  }
}

async function execute(file, i, j, moved) {
  writeFileSync(file, source(i, j, moved));
  const { bindings } = await compile(gamma, file);
  for (const k of [i, j]) {
    const fails = domain.some(n => observe(() => bindings["f" + k](n)).name);
    assert.equal(fails, k !== 0);
  }
  const client = bindings.createOrder({ db: ":memory:", nowMs: () => 0, externals: {} });
  const outcomes = [];
  try {
    for (const value of domain) for (const bound of domain) {
      const id = String(outcomes.length);
      client.create(id, { bound });
      const outcome = observe(() => client.submit(id, value).state);
      if (outcome.name) assert.deepEqual(client.get(id).state, { tag: "Ready" });
      outcomes.push(outcome);
    }
    return outcomes;
  } finally { await client.close(); }
}

const dir = mkdtempSync(join(tmpdir(), "gamma-first-errors-"));
const counts = { pairs: 0, inputPairs: 0, proved: 0, bothPartialProved: 0, changed: 0, unresolved: 0 };
try {
  const files = ["direct.gamma", "let.gamma"].map(f => join(dir, f));
  for (let i = 0; i < helpers.length; i++) for (let j = i; j < helpers.length; j++) {
    const [before, after] = await Promise.all(files.map((f, k) => execute(f, i, j, k === 1)));
    const run = spawnSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20000 });
    assert.ifError(run.error);
    const proof = JSON.parse(run.stdout);
    assert.equal(run.status, { proved: 0, changed: 1, unverified: 2 }[proof.status]);
    assert.ok(proof.obligations.some(o => o.kind === "order" && ["proved", "model"].includes(o.status)), run.stdout);
    if (proof.status === "proved") {
      assert.deepEqual(before, after, `f${i} and f${j} disagree despite a proof`);
      counts.proved++;
      if (i > 0) counts.bothPartialProved++;
    } else if (proof.status === "changed") {
      const { change } = proof;
      const index = n => domain.findIndex(x => Object.is(x, n));
      const value = index(change.event.payload), bound = index(change.input.init.bound);
      assert.ok(value >= 0 && bound >= 0 && change.rolledBack && change.replayed);
      const k = value * domain.length + bound;
      assert.notDeepEqual(before[k], after[k]);
      const defined = x => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
      assert.deepEqual(change.before, defined(before[k]));
      assert.deepEqual(change.after, defined(after[k]));
      counts.changed++;
    } else {
      assert.deepEqual(before, after, `unreplayed change in f${i} or f${j}`);
      counts.unresolved++;
    }
    counts.inputPairs += before.length;
    counts.pairs++;
  }
  assert.deepEqual(counts, order
    ? { pairs: 253, inputPairs: 4048, proved: 81, bothPartialProved: 59, changed: 172, unresolved: 0 }
    : nested ? { pairs: 253, inputPairs: 4048, proved: 99, bothPartialProved: 77, changed: 153, unresolved: 1 }
    : { pairs: 253, inputPairs: 4048, proved: 61, bothPartialProved: 39, changed: 192, unresolved: 0 });
  console.log(JSON.stringify(counts));
} finally { rmSync(dir, { recursive: true, force: true }); }
