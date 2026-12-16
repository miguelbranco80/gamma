// Check each reported request fact against actual queued data. The expected
// values come from the submitted arguments and caller payloads, never the IR.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const pairs = [
  ["Left(order)", "Right(order)"],
  ["Left(order)", "Left(incoming)"],
  ["Left(order)", "Right(incoming)"],
  ["Left(make(id, amount))", "Left(make(id, incoming.amount))"],
  ["Left(make(id, amount))", "Left(make(incoming.id, amount))"],
  ["Left(make(id, amount))", "Right(make(incoming.id, amount))"],
  ["Left(make(id, amount))", "Right(make(id, amount))"],
  ["Left(make(id, amount))", "Right(make(id, amount + 1))"],
  ["Left(make(id, amount))", "Left(make(id, amount + 1))"],
  ["Left(order with { id: id })", "Right(incoming with { id: id })"],
  ["Left(order with { id: id })", "Right(incoming with { id: incoming.id })"],
  ["Left(make(id, amount) with { id: incoming.id })", "Right(make(id, amount))"],
  ["Left(make(id, amount))", "Right(make(id, amount) with { amount: incoming.amount })"],
  ["Left(choose_order(flag, order, incoming))", "Right(order)"],
  ["Left(choose_order(flag, order, incoming))", "Right(incoming)"],
  ["Left(choose_order(flag, make(id, amount), make(id, amount)))", "Right(make(id, amount))"],
  ["Left(Nested.through(id, amount))", "Right(make(id, amount))"],
  ["Left(Nested.through(incoming.id, amount))", "Right(make(id, amount))"],
  ["Left(Nested.through(id, amount))", "Right(Nested.through(id, amount))"],
  ["Left(make(id, amount))", "Left(make(id, amount))", "None"],
  ["Left(make(id, amount))", "Right(make(id, amount))", "Some(Left(incoming))"],
  ["Left(make(id, amount))", "Right(make(incoming.id, amount))", "Some(Left(order))"],
];

function program(left, right, replacement) {
  return `module Trial
version 1
use "./inner.gamma"
use "./nested.gamma"
type Choice = Left(Order) | Right(Order)
type Maybe = Option<Choice>
event { Load(Order) Go }
external Sink { send readonly save(order: Order, id: String, amount: Int, timeout: Duration) -> Saved | TimedOut }
fn make(id: String, amount: Int) -> Order { Order { id: id, amount: amount } }
fn choose_order(first: Bool, left: Order, right: Order) -> Order { if first { left } else { right } }
fn resolve(c: Choice) -> Order { match c { Left(o) => o Right(o) => o } }
states v1 { Ready Waiting(Maybe) Saving terminal Done }
machine Trial(id: String, amount: Int, order: Order, flag: Bool) uses Sink {
  init() => enter Ready
  state Ready {
    ignore Go
    on Load(incoming) => {
      let selected = if flag { ${left} } else { ${right} }
      enter Waiting(Some(selected))
    }
  }
  state Waiting(cache) {
    ${replacement ? "on Load(incoming) => stay Waiting(" + replacement + ")" : "ignore Load"}
    on Go => match cache {
      Some(choice) => { let picked = resolve(choice) send Sink.save(picked, id, amount, timeout: 5s) enter Saving }
      None => enter Done
    }
  }
  state Saving { ignore Load, Go on Sink.save::{Saved | TimedOut} => enter Done }
}`;
}

const read = (value, path) => path.reduce((v, k) => v?.[k], value);

function evaluate(term, input) {
  const [op, a, b] = term;
  switch (op) {
    case "arg": return read(input, term.slice(1));
    case "lit": case "int": return a;
    case "record": return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, evaluate(v, input)]));
    case "+": return evaluate(a, input) + evaluate(b, input);
    default: assert.fail("unexpected request expression " + op);
  }
}

function run(machine, input, arrivals) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "probe", nowMs: () => 0 });
  try {
    const runner = createRunner(machine, db, { execEmit: assert.fail, execSend: assert.fail });
    runner.create("test", input);
    for (const payload of arrivals) runner.dispatch("test", { kind: "Load", payload });
    runner.dispatch("test", { kind: "Go" });
    const [request] = db.claimPendingOutbox("test", 0, machine.protocol.command);
    if (!request) assert.equal(runner.getState("test").state.tag, "Done");
    return request?.payload;
  } finally { db.close(); }
}

test("nested choices and repeated arrivals preserve only facts that hold for actual SQLite requests", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-copies-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "inner.gamma"), `module Inner
version 1
type Order { id: String, amount: Int }
fn make(id: String, amount: Int) -> Order { Order { id: id, amount: amount } }`);
  // A nested helper with the same name as the root helper behaves differently.
  writeFileSync(join(dir, "nested.gamma"), `module Nested
version 1
use "./inner.gamma"
fn make(id: String, amount: Int) -> Order { Inner.make("nested:" + id, amount + 17) }
fn through(x: String, cents: Int) -> Order { make(x, cents) }`);

  let requests = 0, terms = 0, copies = 0, equalities = 0;
  for (const pair of pairs) {
    const file = join(dir, "trial.gamma");
    writeFileSync(file, program(...pair));
    const result = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
    assert.equal(result.status, 0, result.stdout);
    const { fields, equal } = JSON.parse(result.stdout).requestSources;
    assert.deepEqual(fields.find(f => f.name === "Sink.save.id")?.term, ["arg", "id"]);
    if (pair.slice(0, 2).every(branch => branch.includes("Nested.through"))) {
      assert.ok(fields.find(f => f.name === "Sink.save.order")?.stable);
    }
    const { bindings: { trialMachine } } = await compile(gamma, file);
    for (const flag of [false, true]) for (const twice of [false, true]) {
      const message = JSON.stringify({ pair, flag, twice });
      const input = { id: "arg", amount: 101, order: { id: "order", amount: 202 }, flag };
      const arrivals = [{ id: "first", amount: 303 }];
      if (twice) arrivals.push({ id: "second", amount: 404 });
      const request = run(trialMachine, input, arrivals);
      if (twice && pair[2] === "None") { assert.equal(request, undefined, message); continue; }
      assert.ok(request, message);
      requests++;
      const value = field => read(request, field.split(".").slice(2));
      for (const { name, term, stable, copyFrom } of fields) {
        assert.notEqual(value(name), undefined, message);
        if (stable) {
          assert.deepEqual(value(name), evaluate(term, input), message);
          terms++;
        }
        if (copyFrom.length) {
          const possible = copyFrom.some(path => arrivals.some(Load =>
            same(value(name), read({ arg: input, input: { Load } }, path))));
          assert.ok(possible, message + " " + name);
          copies++;
        }
      }
      for (const [first, ...rest] of equal) {
        for (const other of rest) {
          assert.deepEqual(value(first), value(other), message);
          equalities++;
        }
      }
    }
  }
  assert.ok(copies > 0 && equalities > 0);
  t.diagnostic(`${pairs.length} programs, ${requests} requests, ${terms} stable values, ${copies} copy sources, ${equalities} equalities`);
});
