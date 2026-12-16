// Node 24, Z3 on PATH, npm run build:compiler
// node --test 04-bench/automatic/refine-first-errors.test.mjs
// An eager let moves the second helper before the first. The caller can
// observe the first error even when both decisions roll back.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const max = "9007199254740991";

const arithmetic = operator => ({
  name: "ArithmeticError", operator,
  message: "Gamma " + operator + (operator === "/" ? " division by zero" : " result is outside the safe integer range"),
});
const rejected = (value, typeName = "Positive") => {
  const predicate = "Number.isSafeInteger(self) && self >= 0 && ((self > 0))";
  return { name: "RefinementError", typeName, predicate, value,
    message: `Refinement check failed for ${typeName} (where ${predicate}): received ${value}` };
};
const invalid = path => ({ name: "ProtocolError", path, message: `Invalid ${path}, expected Nat` });

function trial(left, right, local) {
  return `module Trial
version 1
type Count = Nat where self <= 2
type Positive = Nat where self > 0
type Other = Nat where self > 0
fn checked(n: Positive) -> Int { n }
fn first(n: Positive, ignored: Int) -> Int { n }
fn left(p: Count) -> ${left}
fn right(p: Count) -> ${right}
event { Score(Count) }
states v1 { Ready terminal Less terminal OtherResult }
machine Trial(bound: Count) {
  init() => enter Ready
  state Ready { on Score(n) => {
    ${local ? "let limit = right(bound)" : ""}
    if left(n) < ${local ? "limit" : "right(bound)"} { enter Less } else { enter OtherResult }
  } }
}`;
}

function pair(t, left, right, transform = x => x) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [false, true].map(local => {
    const file = join(dir, local ? "let.gamma" : "direct.gamma");
    writeFileSync(file, transform(trial(left, right, local), local));
    return file;
  });
  return { files, dir };
}

function compare(files, out) {
  const args = ["refine", ...files, "--json", ...(out ? ["--out", out] : [])];
  const p = spawnSync(gamma, args, { encoding: "utf8", timeout: 20000 });
  assert.ifError(p.error);
  const report = JSON.parse(p.stdout);
  assert.equal(p.status, { proved: 0, changed: 1, unverified: 2 }[report.status]);
  return report;
}

async function check(file, n, bound, expected) {
  const { bindings } = await compile(gamma, file);
  const client = bindings.createTrial({ db: ":memory:", externals: {} });
  try {
    client.create("run", { bound });
    assert.throws(() => client.score("run", n), expected);
    assert.deepEqual(client.get("run").state, { tag: "Ready" });
  } finally { await client.close(); }
}

const divide = "Int { 12 / p }";
const positive = "Positive { p }";
const mixed = "Positive { 1 / p }";
const cases = [
  ["operator", `Int { ${max} + p }`, `Int { ${max} * p }`, 2, 2, arithmetic("+"), arithmetic("*")],
  ["left operand before division", divide, `Int { (${max} + p) / p }`, 0, 1, arithmetic("/"), arithmetic("+")],
  ["earlier parameter check", divide, "Int { checked(p) / p }", 0, 0, arithmetic("/"), rejected(0)],
  ["later argument before first parameter check", "Int { checked(p) }", "Int { first(p, 12 / p) }",
    0, 0, rejected(0), arithmetic("/")],
  ["discarded eager binding", "Int { let unused = 12 / p checked(p) }", "Int { checked(p) }",
    0, 0, arithmetic("/"), rejected(0)],
  ["same predicate under different names", positive, "Other { p }", 0, 0, rejected(0), rejected(0, "Other")],
  ["same type with a different rejected value", positive, "Positive { p - 1 }", 0, 0, rejected(0), rejected(-1)],
  ["plain Nat reports a public path", "Nat { p - 1 }", "Nat { p - 1 }",
    0, 0, invalid("left.result"), invalid("right.result")],
  ["same operator and refinement, different causes", mixed, mixed, 0, 2, arithmetic("/"), rejected(0)],
];

for (const [name, left, right, n, bound, before, after] of cases) {
  test("moving a call changes the first error via " + name, async t => {
    const { files } = pair(t, left, right);
    assert.notDeepEqual(before, after);
    await check(files[0], n, bound, before);
    await check(files[1], n, bound, after);
    for (const order of [files, files.toReversed()]) {
      const report = compare(order);
      assert.ok(["unverified", "changed"].includes(report.status));
      if (report.status === "unverified") {
        assert.ok(report.obligations.some(o => o.kind === "order" && o.status === "model"), report.error);
      }
      assert.deepEqual(report.proven, []);
    }
  });
}

test("two partial calls can have exactly the same public failure", async t => {
  for (const [left, right, x, y, error] of [
    [divide, "Int { 15 / (2 - p) }", 0, 2, arithmetic("/")],
    [`Int { ${max} + p }`, `Int { p + ${max} }`, 1, 2, arithmetic("+")],
    [positive, "Positive { 2 - p }", -0, 2, rejected(0)],
    ["Positive { p - p - 3 }", "Positive { p * 0 - 3 }", 0, 1, rejected(-3)],
  ]) {
    const { files, dir } = pair(t, left, right);
    for (const file of files) await check(file, x, y, error);
    const out = join(dir, "evidence");
    const report = compare(files, out);
    assert.equal(report.status, "proved", report.error);
    assert.equal(compare(files.toReversed()).status, "proved");
    assert.equal(report.obligations[0].kind, "order");
    const smt = join(out, report.obligations[0].file);
    assert.ok(readFileSync(smt, "utf8").includes(error.operator ? "sameArithmeticError" : "sameRefinementError"));
    assert.equal(execFileSync("z3", [smt], { encoding: "utf8" }).trim(), "sat\nunsat");
  }
});

test("two calls to one helper can have independent failing inputs", async t => {
  const twice = source => source.replace("right(bound)", "left(bound)");
  const a = pair(t, divide, positive, twice);
  assert.equal(compare(a.files).status, "proved");
  const b = pair(t, mixed, positive, twice);
  await check(b.files[0], 0, 2, arithmetic("/"));
  await check(b.files[1], 0, 2, rejected(0));
  const report = compare(b.files);
  assert.equal(report.status, "unverified");
  assert.equal(report.obligations[0].status, "model");
});

test("empty domains and equal but unclassified failures stay unverified", async t => {
  const empty = pair(t, divide, divide, source => source.replace("self <= 2", "self > 0 && self == 0"));
  const report = compare(empty.files);
  assert.equal(report.status, "unverified");
  assert.match(report.error, /nonempty domain/);
  const nested = "Int { if p == 0 { checked(p) } else { p } }";
  const { files } = pair(t, nested, nested);
  for (const file of files) await check(file, 0, 0, rejected(0));
  assert.equal(compare(files).status, "unverified");
});

test("an earlier checked call or ignored argument can determine the first error across the whole Nat domain", async t => {
  for (const [left, right, error] of [
    ["Int { checked(p) / p }", positive, rejected(0)],
    ["Int { let ignored = checked(p) 12 / p }", positive, rejected(0)],
    [divide, "Int { choose(12 / p, p) }", arithmetic("/")],
    [`Int { (${max} + p) * p }`, `Int { ${max} + p }`, arithmetic("+")],
  ]) {
    const { files } = pair(t, left, right, source => source.replace("Nat where self <= 2", "Nat")
      .replace("fn checked", "fn choose(ignored: Int, n: Int) -> Int { n }\nfn checked"));
    const n = error.operator === "+" ? Number.MAX_SAFE_INTEGER : 0;
    for (const file of files) await check(file, n, n, error);
    assert.equal(compare(files).status, "proved");
    assert.equal(compare(files.toReversed()).status, "proved");
  }
});

test("a bare Nat failure identifies the same helper path only", async t => {
  const body = "Nat { p - 1 }";
  const { files } = pair(t, body, body, source => source.replace("right(bound)", "left(bound)"));
  for (const file of files) await check(file, 0, 0, invalid("left.result"));
  assert.equal(compare(files).status, "proved");
});

test("a changed predicate string remains observable on the same rejected integer", async t => {
  const { files } = pair(t, positive, positive, (source, local) =>
    local ? source.replace("self > 0", "self >= 1") : source);
  const earlier = rejected(0);
  const later = { ...earlier, predicate: earlier.predicate.replace("self > 0", "self >= 1"),
    message: earlier.message.replace("self > 0", "self >= 1") };
  await check(files[0], 0, 0, earlier);
  await check(files[1], 0, 0, later);
  assert.notEqual(compare(files).status, "proved");
  assert.notEqual(compare(files.toReversed()).status, "proved");
});
