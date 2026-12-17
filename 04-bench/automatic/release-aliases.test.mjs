// node --test 04-bench/automatic/release-aliases.test.mjs
// The proof works on copies. Execute the original generated programs, too.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { sources, verify } from "../exp9-field-recalls/recipe.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const constructor = "a record constructor on validated values";
const binding = "a local state binding";
const fresh = "freshDecisionEquivalence";
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required for the reversed inequality" };

function program(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-aliases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, source);
  execFileSync(gamma, ["check", file], { encoding: "utf8" });
  return file;
}

function refine(a, b, expected, ...options) {
  const run = spawnSync(gamma, ["refine", a, b, "--json", ...options], { encoding: "utf8", timeout: 30_000 });
  assert.ifError(run.error);
  assert.equal(run.status, { proved: 0, unverified: 2 }[expected], run.stdout + run.stderr);
  const proof = JSON.parse(run.stdout);
  assert.equal(proof.status, expected);
  if (!options.includes("--require-migration")) assert.deepEqual(proof.proven, expected === "proved" ? [fresh] : []);
  return proof;
}

function both(a, b, expected, ...rules) {
  const left = refine(a, b, expected), right = refine(b, a, expected);
  for (const r of [left, right]) {
    assert.equal(r.enforcement, "included");
    for (const rule of rules) assert.ok(r.normalizations.includes(rule), rule);
    if (rules.length) {
      assert.deepEqual(r.obligations, []);
      assert.deepEqual(r.renamed, []);
      assert.equal(r.commonDigest, left.commonDigest);
    }
  }
  return left;
}

test("the two structural recall edits need no solver or saved-field correspondence", t => {
  verify();
  const a = program(t, sources.original);
  for (const [id, rule] of [["51a7", constructor], ["d4e6", binding]]) {
    const b = program(t, sources[id]);
    const r = both(a, b, "proved", rule);
    assert.equal(r.incomingMigration.status, "none");
    assert.equal(r.solver, undefined);
    assert.equal(JSON.parse(execFileSync(gamma, ["compat", a, b, "--json"])).status, "compatible");
    const gated = refine(a, b, "unverified", "--require-migration");
    assert.deepEqual(gated.proven, [fresh]);
    assert.equal(gated.migration.status, "unverified");
  }
});

test("all five recall refactors prove both ways, and none of the seventeen source changes do", solver, t => {
  verify();
  const key = readFileSync(new URL("../exp9-field-recalls/answers.tsv", import.meta.url), "utf8");
  const edits = key.trim().split("\n").slice(1).map(line => line.split("\t"))
    .filter(([id]) => id !== "original" && Object.hasOwn(sources, id));
  assert.equal(edits.length, 22);
  assert.equal(edits.filter(([, kind]) => kind === "refactor").length, 5);
  const a = program(t, sources.original);
  for (const [id, kind] of edits) {
    both(a, program(t, sources[id]), kind === "refactor" ? "proved" : "unverified");
  }
});

const direct = `module Mail
version 1
type Desk { route: String, alternate: String }
type Label { route: String, sender: String, number: Nat }
type Positive = Int where self > 0
event { Post { sender: String, number: Nat, spare: Int } }
external Depot {
  send deliver(label: Label, timeout: Duration) -> Printed | TimedOut | UncertainCrash
}
states v1 { Ready(Desk) Waiting(Label) terminal Done(String) }
machine Mail(first: Desk) uses Depot {
  init() => enter Ready(first)
  state Ready(box) {
    on Post(item) => {
      let label = Label { route: box.route, sender: item.sender, number: item.number }
      send Depot.deliver(label, timeout: 3s)
      enter Waiting(label)
    }
  }
  state Waiting(label) {
    ignore Post
    on Depot.deliver::Printed => enter Done(label.route)
    on Depot.deliver::{TimedOut | UncertainCrash} => enter Done("later")
  }
}
view v1 -> String {
  Ready(box) => box.route
  Waiting(label) => label.sender
  Done(answer) => answer
}
contract { enforce numbered on Depot.deliver(label) => label.number >= 1 }`;

// Both parameter names also have different meanings in the caller.
const extracted = direct.replace("event {", `fn pack(item: Desk, box: String, n: Nat) -> Label {
  Label { route: item.route, sender: box, number: n }
}
event {`).replace("Label { route: box.route, sender: item.sender, number: item.number }", "pack(box, item.sender, item.number)");
const renamed = extracted.replace("state Waiting(label)", "state Waiting(parcel)").replace("Done(label.route)", "Done(parcel.route)");

async function send(file, number, adapt = x => x) {
  const { bindings: { mailMachine: m, mailViews: views } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 23 });
  const calls = [];
  const runner = createRunner(m, store, {
    execEmit: assert.fail,
    async execSend({ kind, payload }) {
      assert.equal(kind, "Depot.deliver");
      calls.push(adapt(payload.label));
      return { tag: "Printed" };
    },
  });
  try {
    runner.create("box", { first: { route: "North", alternate: "South" } });
    try {
      runner.dispatch("box", { kind: "Post", payload: { sender: "Ada", number, spare: 0 } });
    } catch (error) {
      assert.equal(runner.getState("box").state.tag, "Ready");
      assert.equal(store.db.prepare("SELECT count(*) n FROM outbox").get().n, 0);
      throw error;
    }
    assert.equal(views.v1(runner.getState("box").state), "Ada");
    await runner.pump("box");
    return { calls, answer: views.v1(runner.getState("box").state) };
  } finally { store.close(); }
}

test("simultaneous substitution preserves the committed label, display and reply", async t => {
  const a = program(t, direct), b = program(t, extracted), c = program(t, renamed);
  both(a, b, "proved", constructor);
  both(b, c, "proved", binding);
  both(a, c, "proved", constructor, binding);
  for (const file of [a, b, c]) {
    for (const number of [1, 78, Number.MAX_SAFE_INTEGER]) {
      assert.deepEqual(await send(file, number), { calls: [{ route: "North", sender: "Ada", number }], answer: "North" });
    }
    await assert.rejects(send(file, 0), { name: "ContractError" });
  }
  const wrong = program(t, renamed.replace("route: item.route", "route: item.alternate"));
  both(a, wrong, "unverified");
  assert.deepEqual(await send(wrong, 3), { calls: [{ route: "South", sender: "Ada", number: 3 }], answer: "South" });
  // A changed adapter remains outside the compiler's comparison.
  const host = await send(c, 3, x => ({ ...x, route: "South" }));
  assert.equal(host.answer, "North");
  assert.equal(host.calls[0].route, "South");
});

test("eager unused arguments, executable rules and the protocol still matter", async t => {
  const a = program(t, direct);
  for (const [ty, arg, name] of [["Int", "1 / item.spare", "ArithmeticError"], ["Positive", "item.spare", "RefinementError"]]) {
    const b = program(t, renamed.replace("n: Nat)", "n: Nat, unused: " + ty + ")")
      .replace("item.number)", "item.number, " + arg + ")"));
    both(a, b, "unverified");
    await assert.rejects(send(b, 1), { name });
  }
  const changed = program(t, renamed.replace("number >= 1", "number >= 2"));
  assert.match(both(a, changed, "unverified").error, /enforcement/);
  assert.equal(refine(a, changed, "proved", "--decisions-only").enforcement, "excluded");
  await assert.rejects(send(changed, 1), { name: "ContractError" });
  for (const text of [
    renamed.replace("timeout: 3s", "timeout: 2s"),
    renamed.replace("Done(parcel.route)", "Done(parcel.sender)"),
    renamed.replace("Waiting(label) => label.sender", "Waiting(label) => label.route"),
    renamed.replaceAll(/\bsender\b/g, "source"),
  ]) both(a, program(t, text), "unverified");
});

test("a discarded record still runs every helper argument and result validator", async t => {
  for (const [param, field, error] of [
    ["Nat", "Int", "ProtocolError"], ["Positive", "Int", "RefinementError"],
    ["Int", "Nat", "ProtocolError"], ["Int", "Positive", "RefinementError"],
  ]) {
    const text = `module Discard
version 1
type Positive = Int where self > 0
type Value { amount: ${field} }
event { Record(Int) }
states v1 { Ready terminal Done(Int) }
machine Discard() {
  init() => enter Ready
  state Ready { on Record(input) => { let scratch = Value { amount: input } enter Done(input) } }
}`;
    const a = program(t, text);
    const b = program(t, text.replace("event {", `fn wrap(n: ${param}) -> Value { Value { amount: n } }\nevent {`)
      .replace("Value { amount: input }", "wrap(input)"));
    both(a, b, "unverified");
    for (const file of [a, b]) {
      const { bindings: { discardMachine: m } } = await compile(gamma, file);
      const step = payload => m.step({ tag: "Ready" }, { kind: "Record", payload }, assert.fail, 0, {}).nextState;
      assert.deepEqual(step(1), { tag: "Done", value: 1 });
      if (file === b) assert.throws(() => step(-1), { name: error });
      else assert.deepEqual(step(-1), { tag: "Done", value: -1 });
    }
  }
});

test("the clock, nonnegative inputs, literals and nested records retain their validated domains", async t => {
  const text = `module Stamp
version 1
type Note { author: String }
type Entry { at: Instant, delay: Duration, retries: Nat, note: Note }
event { Add { count: Nat, note: Note } }
states v1 { Ready terminal Done(Entry) }
machine Stamp() {
  init() => enter Ready
  state Ready {
    on Add(x) => enter Done(Entry { at: now, delay: x.count, retries: 0, note: x.note })
  }
}`;
  const a = program(t, text);
  const b = program(t, text.replace("event {", `fn record(t: Instant, d: Duration, r: Nat, n: Note) -> Entry {
  Entry { at: t, delay: d, retries: r, note: n }
}
event {`).replace("Entry { at: now, delay: x.count, retries: 0, note: x.note }", "record(now, x.count, 0, x.note)"));
  both(a, b, "proved", constructor);
  for (const file of [a, b]) {
    const { bindings: { stampMachine: m } } = await compile(gamma, file);
    for (const count of [0, 17, Number.MAX_SAFE_INTEGER]) {
      const note = { author: "Tess" };
      const event = { kind: "Add", payload: { count, note } };
      const at = count - 50;
      const result = m.step({ tag: "Ready" }, event, assert.fail, at, {});
      assert.deepEqual(result.nextState, { tag: "Done", value: { at, delay: count, retries: 0, note } });
    }
  }
});

const scopes = name => `module Scope
version 1
event { Change(String) Replace(String) Amend(String) }
external Log { emit see(value: String) }
states v1 { Ready(String) terminal Done(String) }
machine Scope(other: String) uses Log {
  init() => enter Ready("outer")
  state Ready(${name}) {
    on Change(item) => {
      if let Some(held) = Some(item) { emit Log.see(held) } else { emit Log.see(${name}) }
      let x = match Some(item) { Some(held) => held None => ${name} }
      let y = if item != "" { let held = item held } else { ${name} }
      emit Log.see(x)
      emit Log.see(y)
      emit Log.see(other)
      match Some(item) {
        Some(held) => enter Done(held)
        None => enter Done(${name})
      }
    }
    on Replace(held) => enter Done(held)
    on Amend(item) => { let held = ${name} + item enter Done(held) }
  }
}`;

async function effects(file) {
  const { bindings: { scopeMachine: m } } = await compile(gamma, file);
  const ctx = { other: "context" };
  const start = m.init(ctx, assert.fail, 0, ctx).nextState;
  const run = kind => m.step(start, { kind, payload: "event" }, assert.fail, 0, ctx);
  const change = run("Change");
  return [...change.emits.map(e => e.payload.value), change.nextState.value,
    run("Replace").nextState.value, run("Amend").nextState.value];
}

test("only the actual state reads move across nested patterns and local bindings", async t => {
  const a = program(t, scopes("held")), b = program(t, scopes("saved"));
  both(a, b, "proved", binding);
  const expected = ["event", "event", "event", "context", "event", "event", "outerevent"];
  for (const file of [a, b]) assert.deepEqual(await effects(file), expected);
  for (const [at, from, to] of [
    [0, "emit Log.see(held)", "emit Log.see(saved)"],
    [1, "Some(held) => held", "Some(held) => saved"],
    [2, "let held = item held", "let held = item saved"],
    [4, "Some(held) => enter Done(held)", "Some(held) => enter Done(saved)"],
    [5, "Replace(held) => enter Done(held)", "Replace(held) => enter Done(saved)"],
    [6, "+ item enter Done(held)", "+ item enter Done(saved)"],
  ]) {
    const wrong = program(t, scopes("saved").replace(from, to));
    both(a, wrong, "unverified");
    assert.deepEqual(await effects(wrong), expected.with(at, "outer"));
  }
  // Here the new name captures a genuine read of the immutable parameter.
  const captured = program(t, scopes("other"));
  both(a, captured, "unverified");
  assert.deepEqual(await effects(captured), expected.with(3, "outer"));
});

test("a send reads the old number before binding its new attempt ID", async t => {
  const source = name => `module Ticket
version 1
event { Start }
external Hall { send readonly fetch(old: Nat, timeout: Duration) -> Found | TimedOut }
states v1 { Ready(Nat) Waiting(AttemptId) terminal Done(AttemptId) }
machine Ticket() uses Hall {
  init() => enter Ready(78)
  state Ready(${name}) {
    on Start => {
      let number = send Hall.fetch(${name}, timeout: 1s)
      enter Waiting(number)
    }
  }
  state Waiting(slot) {
    ignore Start
    on Hall.fetch::{Found | TimedOut} => enter Done(slot)
  }
}`;
  const a = program(t, source("number")), b = program(t, source("saved"));
  const wrong = program(t, source("saved").replace("Waiting(number)", "Waiting(saved)"));
  both(a, b, "proved", binding);
  both(a, wrong, "unverified");
  for (const file of [a, b, wrong]) {
    const { bindings: { ticketMachine: m } } = await compile(gamma, file);
    const start = m.init({}, assert.fail, 0, {}).nextState;
    let count = 0;
    const result = m.step(start, { kind: "Start" }, () => ++count, 0, {});
    assert.equal(count, 1);
    assert.deepEqual(result.outboxCmds.map(x => [x.attemptId, x.payload]), [[1, { old: 78 }]]);
    assert.deepEqual(result.nextState, { tag: "Waiting", value: file === wrong ? 78 : 1 });
  }
});

test("a fresh match cannot excuse a changed reader of a waiting v1 label", async t => {
  const a = program(t, direct);
  const next = renamed.replace("version 1", "version 2").replace("machine Mail", `states v2 { Ready(Desk) Waiting(Label) terminal Done(String) }
migrate v1 -> v2 {
  Ready(box) => Ready(box)
  Waiting(label) => Waiting(label)
  Done(answer) => Done(answer)
}
machine Mail`);
  const b = program(t, next);
  const c = program(t, next.replace("=> Waiting(label)", "=> Waiting(Label { route: label.sender, sender: label.route, number: label.number })"));
  for (const file of [b, c]) {
    assert.equal(JSON.parse(execFileSync(gamma, ["compat", a, file, "--json"])).status, "compatible");
    assert.deepEqual(refine(a, file, "proved").proven, [fresh]);
    const gate = refine(a, file, file === b ? "proved" : "unverified", "--require-migration");
    assert.deepEqual(gate.proven, file === b ? [fresh, "savedPayloadPreservation"] : [fresh]);
    const { bindings: { mailMachine: m, mailViews: views } } = await compile(gamma, file);
    const saved = { tag: "Waiting", value: { route: "North", sender: "Ada", number: 8 } };
    m.protocol.state(1, saved);
    const migrated = m.migrate(1, saved, { first: { route: "North", alternate: "South" } });
    m.protocol.state(2, migrated);
    assert.equal(views.v1(migrated), file === b ? "Ada" : "North");
  }
});
