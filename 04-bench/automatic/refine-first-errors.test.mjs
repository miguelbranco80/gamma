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
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { describe } from "../../compiler/bin/model/compare-runtime.mjs";
import { replayOrder } from "../../compiler/bin/model/order-replay.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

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
      assert.equal(report.status, "changed", report.error);
      assert.ok(report.obligations.some(o => o.kind === "order" && o.status === "model"), report.error);
      const { change } = report;
      assert.equal(change.rolledBack, true);
      assert.notDeepEqual(change.before, change.after);
      await check(order[0], change.event.payload, change.input.init.bound, change.before);
      await check(order[1], change.event.payload, change.input.init.bound, change.after);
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
  assert.equal(report.status, "changed");
  assert.equal(report.obligations[0].status, "model");
});

test("empty domains and failures beyond the traversal limit stay unverified", async t => {
  const empty = pair(t, divide, divide, source => source.replace("self <= 2", "self > 0 && self == 0"));
  const report = compare(empty.files);
  assert.equal(report.status, "unverified");
  assert.match(report.error, /nonempty domain/);
  const nested = "Int { level9(p) }";
  const chain = ["fn level0(n: Count) -> Int { checked(n) }"];
  for (let i = 1; i <= 9; i++) chain.push(`fn level${i}(n: Count) -> Int { level${i - 1}(n) }`);
  const inner = s => s.replace("fn left", chain.join("\n") + "\nfn left");
  const { files } = pair(t, nested, nested, inner);
  for (const file of files) await check(file, 0, 0, rejected(0));
  assert.equal(compare(files).status, "unverified");
});

test("nested calls run arguments, parameter checks, body and result check in that order", async t => {
  const inside = "Int { inside(p) }";
  const cases = [
    ["fn inside(n: Count) -> Int { checked(n) }", inside, rejected(0), 0],
    ["fn inside(n: Count) -> Positive { n }", "Int { inside(2 - p) }", rejected(0), 2],
    ["fn inside(n: Positive) -> Int { 12 / n }", inside, rejected(0), 0],
    ["fn inside(n: Positive, ignored: Int) -> Int { n }", "Int { inside(p, 12 / p) }", arithmetic("/"), 0],
    ["fn inside(n: Count) -> Positive { 12 / n }", inside, arithmetic("/"), 0],
    ["fn inside(n: Count) -> Int { 12 / n }", "Int { if p == 0 { checked(p) } else { inside(p) } }", rejected(0), 0],
    ["fn inside(n: Count) -> Int { let unused = 12 / n checked(n) }", inside, arithmetic("/"), 0],
  ];
  for (const [declaration, body, error, n] of cases) {
    const add = s => s.replace("fn left", declaration + "\nfn left");
    const [same, different] = error.operator ? [divide, positive] : [positive, divide];
    const good = pair(t, body, same, add);
    for (const file of good.files) await check(file, n, 0, error);
    for (const order of [good.files, good.files.toReversed()]) {
      assert.equal(compare(order).status, "proved", declaration);
    }
    const bad = pair(t, body, different, add);
    const report = compare(bad.files);
    assert.equal(report.status, "changed", declaration);
    assert.deepEqual(report.change.before, error);
    assert.deepEqual(report.change.after, error.operator ? rejected(0) : arithmetic("/"));
    await check(bad.files[1], n, 0, report.change.after);
  }
});

test("a nested plain Nat rejection identifies the exact parameter or result", async t => {
  const add = s => s.replace("fn left", [
    "fn plain(x: Nat, y: Nat) -> Nat { x + y - 1 }",
    "fn left",
  ].join("\n"));
  const choices = [
    ["Int { plain(p - 1, p) }", invalid("plain.x")],
    ["Int { plain(p, p - 1) }", invalid("plain.y")],
    ["Int { plain(p, p) }", invalid("plain.result")],
  ];
  for (const [a, first] of choices) for (const [b, last] of choices) {
    const { files } = pair(t, a, b, add);
    await check(files[0], 0, 0, first);
    await check(files[1], 0, 0, last);
    const report = compare(files);
    if (a === b) assert.equal(report.status, "proved", report.error);
    else {
      assert.equal(report.status, "changed", report.error);
      assert.deepEqual(report.change.before, first);
      assert.deepEqual(report.change.after, last);
    }
  }
});

test("one bare Nat path can hide different rejected integers", async t => {
  const body = "Nat { p - 2 }";
  const { files } = pair(t, body, body, s => s.replace("right(bound)", "left(bound)"));
  for (const file of files) await check(file, 0, 1, e => {
    assert.equal(Object.hasOwn(e, "value"), false);
    const { name, path, message } = e;
    assert.deepEqual({ name, path, message }, invalid("left.result"));
    return true;
  });
  for (const order of [files, files.toReversed()]) {
    const report = compare(order);
    assert.equal(report.status, "unverified");
    const model = report.obligations[0].assignment;
    assert.deepEqual([model["first.p"] - 2, model["second.p"] - 2].sort((a, b) => a - b), [-2, -1]);
  }
  // The very same result check can be proved across the entire Nat
  // domain when the argument really is shared, even on rejected values.
  const shared = pair(t, body, body, s => s.replace("Nat where self <= 2", "Nat")
    .replace("right(bound)", "left(n)"));
  for (const file of shared.files) {
    await check(file, 0, 1, invalid("left.result"));
    await check(file, 1, 0, invalid("left.result"));
  }
  assert.equal(compare(shared.files).status, "proved");
  assert.equal(compare(shared.files.toReversed()).status, "proved");
});

test("lazy branches, local bindings and argument validation respect earlier failures", async t => {
  const two = s => s.replace("fn left", "fn two(a: Positive, b: Other) -> Int { b }\nfn left");
  for (const [body, same, different, error] of [
    ["if p == 0 { checked(p) } else { p }", positive, divide, rejected(0)],
    ["if p == 0 || checked(p) > 0 { 12 / p } else { p }", divide, positive, arithmetic("/")],
    ["if p != 0 && checked(p) > 0 { p } else { 12 / p }", divide, positive, arithmetic("/")],
    ["let spare = p let next = checked(spare) 12 / p", positive, divide, rejected(0)],
    ["p + (12 / p)", divide, positive, arithmetic("/")],
    ["two(p, p)", positive, "Other { p }", rejected(0)],
    ["two(1, p)", "Other { p }", positive, rejected(0, "Other")],
    ["two(p, 12 / p)", divide, positive, arithmetic("/")],
    ["two(checked(p), 12 / p)", positive, divide, rejected(0)],
  ]) {
    const lhs = "Int { " + body + " }";
    const good = pair(t, lhs, same, two);
    for (const file of good.files) await check(file, 0, 0, error);
    assert.equal(compare(good.files).status, "proved", body);
    const bad = pair(t, lhs, different, two);
    const report = compare(bad.files);
    assert.equal(report.status, "changed", body);
    assert.deepEqual(report.change.before, error);
  }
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

test("a caller can reach errors on two uncommon inputs supplied by the order model", async t => {
  const { files } = pair(t, "Int { 12 / (p - 34627) }",
    "Positive { if p < 12345 { 12345 - p } else { p - 12345 } }",
    s => s.replace("Nat where self <= 2", "Nat"));
  const r = compare(files);
  assert.equal(r.status, "changed", r.error);
  assert.equal(r.change.input.init.bound, 12345);
  assert.equal(r.change.event.payload, 34627);
  await check(files[0], 34627, 12345, arithmetic("/"));
  await check(files[1], 34627, 12345, rejected(0));
});

test("two calls on one validated input can fail on mutually exclusive values", async t => {
  const opposite = "Positive { 2 - p }";
  const copy = s => s.replace("on Score(n) => {", "on Score(n) => { let point = n");
  for (const transform of [
    s => s.replace("right(bound)", "right(n)"),
    s => copy(s).replace("right(bound)", "right(point)"),
  ]) {
    const { files, dir } = pair(t, divide, opposite, transform);
    for (const file of files) {
      await check(file, -0, 2, arithmetic("/"));
      await check(file, 2, 0, rejected(0));
      const { bindings } = await compile(gamma, file);
      const client = bindings.createTrial({ db: ":memory:", externals: {} });
      try {
        client.create("one", { bound: 2 });
        assert.deepEqual(client.score("one", 1).state, { tag: "OtherResult" });
      } finally { await client.close(); }
    }
    const out = join(dir, "evidence"), report = compare(files, out);
    assert.equal(report.status, "proved", report.error);
    assert.equal(compare(files.toReversed()).status, "proved");
    const [proof] = report.obligations;
    assert.equal(proof.kind, "order");
    assert.equal(execFileSync("z3", [join(out, proof.file)], { encoding: "utf8" }).trim(), "sat\nunsat");
    const conflict = pair(t, divide, positive, transform);
    assert.equal(compare(conflict.files).status, "changed");
  }
  // Rebinding an input cannot change the value of the earlier copy.
  const distinct = pair(t, divide, opposite, s => copy(s).replace("let point = n", "let point = n let n = bound")
    .replace("left(n)", "left(point)").replace("right(bound)", "right(n)"));
  await check(distinct.files[0], 0, 2, arithmetic("/"));
  await check(distinct.files[1], 0, 2, rejected(0));
  assert.equal(compare(distinct.files).status, "changed");
});

test("a record and a scalar projection share only the exact validated leaf", async t => {
  const ticket = field => s => s
    .replace("fn left(p: Count) -> Int { 12 / p }",
      "type Ticket { units: Count, limit: Count }\nfn left(row: Ticket) -> Int { 12 / row.units }")
    .replace("event { Score(Count) }", "event { Score { ticket: Ticket } }")
    .replace("on Score(n) => {", "on Score(n) => { let copy = n.ticket")
    .replace("left(n)", "left(copy)")
    .replace("right(bound)", "right(n.ticket." + field + ")");
  const make = field => pair(t, divide, "Positive { 2 - p }", ticket(field)).files;
  const shared = make("units"), separate = make("limit");
  const payload = { ticket: { units: 0, limit: 2 } };
  for (const file of shared) await check(file, payload, 0, arithmetic("/"));
  assert.equal(compare(shared).status, "proved");
  assert.equal(compare(shared.toReversed()).status, "proved");
  await check(separate[0], payload, 0, arithmetic("/"));
  await check(separate[1], payload, 0, rejected(0));
  const report = compare(separate);
  assert.equal(report.status, "changed", report.error);
  assert.deepEqual(report.change.event.payload, payload);
  assert.equal(report.obligations[0].variables.length, 2);
});

test("one use of the same helpers on separate inputs needs its own proof", async t => {
  const { files } = pair(t, divide, "Positive { 2 - p }", (s, local) => s
    .replace("event { Score(Count) }", "event { Score(Count) Repeat(Count) }")
    .replace("on Score(n)", `on Repeat(n) => {
      ${local ? "let limit = right(n)" : ""}
      if left(n) < ${local ? "limit" : "right(n)"} { enter Less } else { enter OtherResult }
    }
    on Score(n)`));
  await check(files[0], 0, 2, arithmetic("/"));
  await check(files[1], 0, 2, rejected(0));
  for (const order of [files, files.toReversed()]) {
    const report = compare(order);
    assert.equal(report.status, "changed", report.error);
    assert.deepEqual(report.obligations.map(o => o.status), ["proved", "model"]);
    assert.equal(report.change.event.kind, "Score");
  }
});

test("independent failures can be unreachable at startup or hidden behind another event", t => {
  for (const transform of [
    s => s.replace("init() => enter Ready", "init() => { if bound == 0 { enter Less } else { enter Ready } }"),
    s => s.replace("event { Score", "event { Begin Score").replace("v1 { Ready", "v1 { Initial Ready")
      .replace("init() => enter Ready", "init() => enter Initial\n  state Initial { on Begin => enter Ready ignore Score }")
      .replace("state Ready { on", "state Ready { ignore Begin on"),
  ]) {
    const { files } = pair(t, divide, positive, transform);
    const r = compare(files);
    assert.equal(r.obligations[0]?.status, "model", r.error);
    assert.equal(r.status, "unverified");
    assert.equal(r.change, undefined);
  }
  const { files } = pair(t, divide, positive);
  const excluded = compare([...files, "--decisions-only"]);
  assert.equal(excluded.status, "unverified");
  assert.equal(excluded.enforcement, "excluded");
});

const prefix = s => s
  .replace("event { Score(Count) }", `event { Score(Count) }
external Desk { emit choose(n: Count) send readonly find(timeout: Duration) -> Ok | TimedOut }`)
  .replace("Trial(bound: Count)", "Trial(bound: Count) uses Desk")
  .replace("init() => enter Ready", "init() => { emit Desk.choose(bound) send Desk.find(timeout: 3s) enter Ready }")
  .replace("state Ready { on Score", `state Ready after 4s => Expire {
    on Expire => enter Less
    on Desk.find::{Ok | TimedOut} => enter Less
    on Score`);

test("the same admitted input fails twice without consuming its ID, timer or pending request", async t => {
  const { files } = pair(t, divide, positive, prefix);
  const { status, change } = compare(files);
  assert.equal(status, "changed");
  const { instanceId, atMs, init } = change.input;
  for (const [i, file] of files.entries()) {
    const { bindings: { trialMachine } } = await compile(gamma, file);
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => atMs });
    try {
      const emits = [];
      const runner = createRunner(trialMachine, store, { execEmit: x => emits.push(x), execSend: assert.fail });
      runner.create(instanceId, init);
      for (let retry = 0; retry < 2; retry++) {
        assert.throws(() => runner.dispatch(instanceId, change.event), i ? rejected(0) : arithmetic("/"));
        assert.equal(store.db.isTransaction, false);
        assert.equal(runner.getState(instanceId).version, 1);
        assert.equal(store.db.prepare("SELECT count(*) n FROM consumed_events").get().n, 0);
        assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Pending");
        assert.equal(store.db.prepare("SELECT due_at_ms FROM timers WHERE status='Active'").get().due_at_ms, 4000);
        assert.equal(emits.length, 1);
      }
    } finally { store.close(); }
  }
});

test("the replay itself rejects different prefixes even without the source check", async t => {
  const { files } = pair(t, divide, positive, prefix);
  async function load(file) {
    const probe = new URL("../../compiler/bin/model/compare-runtime.mjs", import.meta.url).href;
    const { layout } = describe((await compile(gamma, file, probe)).bindings.trialMachine.protocol);
    const machine = (await compile(gamma, file)).bindings.trialMachine;
    return { machine, layout, views: {}, hints: { integers: [], strings: [] } };
  }
  const old = await load(files[0]), source = readFileSync(files[1], "utf8");
  const model = { "first.p": 0, "second.p": 0 };
  assert.equal(replayOrder([old, await load(files[1])], model).rolledBack, true);
  for (const edit of [
    s => s.replace("Desk.choose(bound)", "Desk.choose(1)"),
    s => s.replace("3s", "2s"),
    s => s.replace("4s", "5s"),
    s => s.replace("right(p: Count) -> Positive", "right(p: Count) -> Int").replace("12 / p", "p"),
  ]) {
    const next = edit(source);
    assert.notEqual(source, next);
    writeFileSync(files[1], next);
    assert.equal(replayOrder([old, await load(files[1])], model), undefined);
  }
});

test("review saves the model and replays the changed public error", t => {
  const { files, dir } = pair(t, divide, positive);
  const out = join(dir, "review");
  const run = spawnSync(gamma, ["review", ...files, "--json", "--out", out], { encoding: "utf8", timeout: 60000 });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stderr);
  const report = JSON.parse(run.stdout), proof = report.evidence.proof;
  assert.equal(report.status, "changed");
  assert.equal(proof.change.replayed,true);
  assert.equal(proof.status, "changed");
  assert.deepEqual(proof, JSON.parse(readFileSync(join(out, "proof", "report.json"), "utf8")));
  assert.deepEqual(proof.change.before, arithmetic("/"));
  assert.deepEqual(proof.change.after, rejected(0));
  const [item] = proof.obligations;
  assert.equal(item.status, "model");
  assert.deepEqual(item.assignment, { "first.p": 0, "second.p": 0 });
  const smt = join(out, "proof", item.file);
  assert.equal(hash(readFileSync(smt)), item.digest);
  assert.equal(execFileSync("z3", [smt], { encoding: "utf8" }).trim(), "sat\nsat");
});
