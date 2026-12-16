import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const read = file => readFileSync(resolve(import.meta.dirname, "..", file), "utf8");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-projections-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, code) => {
    const file = join(dir, name + ".gamma");
    writeFileSync(file, code);
    return file;
  };
}

function review(file) {
  const run = invoke(import.meta.dirname, gamma, ["review", file, "--json"]);
  const r = JSON.parse(run.stdout);
  assert.equal(r.status, "analyzed", r.error ?? JSON.stringify(r.evidence.current?.diagnostics));
  return r.evidence.currentExecutions.authorityPairs;
}

// Replay a single history with the actual generated program and SQLite.
// There is no need to vary the caller's input to see a deterministic swap.
function claims(p, exchange, writer) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  try {
    const [{ init }, ...steps] = exchange.trace;
    const id = init.operation ?? "trip";
    if (writer) db.linkWriter(p, writer, assert.fail);
    db.createInstance(p, id, init);
    const issue = () => db.claimPendingOutbox(id, 0, p.protocol.command);
    const calls = issue();
    for (const { event } of steps) {
      if (event.attemptId) assert.equal(calls.at(-1).attemptId, event.attemptId);
      assert.ok(db.dispatchEvent(p, id, event).accepted);
      calls.push(...issue());
    }
    const source = calls.find(c => c.attemptId === exchange.request.attemptId);
    assert.equal(source.kind, exchange.request.kind);
    assert.deepEqual(source.payload, exchange.request.payload);
    assert.deepEqual(calls.at(-1).payload, exchange.write.payload);
    return calls.map(c => c.payload);
  } finally { db.close(); }
}

const moves = ({ changes }) => changes.map(c => [c.field, c.from]);

test("one order can determine the whole later order and still have two fields trade places", async t => {
  const save = fixture(t);
  const payments = "04-bench/exp4-payments/";
  save("protocol", stripped(payments + "protocol.gamma"));
  const original = stripped(payments + "payout.gamma");
  const swap = s => s.replace("Bank.post(\n      payment(operation, payee,", "Bank.post(\n      payment(payee, operation,");
  assert.deepEqual(review(save("original", original)).crossedFields, []);
  const file = save("swapped", swap(original));
  const stdout = invoke(import.meta.dirname, gamma, ["review", file]).stdout;
  assert.match(stdout, /Bank.post at L\d+ used Approvals.check::Granted from Approvals.check at L\d+/);
  assert.match(stdout, /Payment Approvals.check.order → Bank.post.order · operation ← payee, payee ← operation/);
  const r = review(file);
  assert.deepEqual(r.pairs, []);
  const [exchange] = r.crossedFields;
  assert.ok(exchange.replayed);
  const line = name => original.split("\n").findIndex(text => text.includes("await " + name)) + 1;
  assert.deepEqual(exchange.requestLines, [line("Approvals.check")]);
  assert.deepEqual(exchange.writeLines, [line("Bank.post")]);
  assert.deepEqual(exchange.copies, ["Bank.post.permit"]);
  const [subject] = exchange.subjects;
  assert.equal(subject.type, "Payment");
  assert.deepEqual(moves(subject), [["operation", "payee"], ["payee", "operation"]]);
  const { payoutMachine } = (await compile(gamma, file)).bindings;
  const { writerMachine } = (await compile(gamma, save("writer", stripped(payments + "writer.gamma")))).bindings;
  const [approval, posting] = claims(payoutMachine, exchange, writerMachine);
  assert.equal(approval.order.operation, exchange.trace[0].init.operation);
  assert.equal(posting.order.payee, approval.order.operation);
  assert.equal(posting.order.operation, approval.order.payee);
  assert.notEqual(posting.order.payee, approval.order.payee);
  const fixed = review(save("fixed", original.replace("gross), timeout: 5s) as Authorizing", "100), timeout: 5s) as Authorizing")));
  assert.equal(fixed.pairs.length, 1);
  assert.deepEqual(fixed.crossedFields, []);
  const guarded = review(save("guarded", swap(read("exp4-payments/payout-v2.gamma"))));
  assert.ok(guarded.rejected > 0);
  assert.deepEqual(guarded.crossedFields, []);
});

const reverse = "Leg { departure: outward.arrival, arrival: outward.departure }";
const trips = `module Trips
version 1
type Leg { departure: String, arrival: String }
external Trains {
  send readonly price(journey: Leg, timeout: Duration) -> Quote(String) | TimedOut
  send book(route: Leg, code: String, timeout: Duration) -> Booked | TimedOut | UncertainCrash
}
states v1 { Outward Inward(String) Booking terminal Finished }
machine Trips(outward: Leg) uses Trains {
  init() => { send Trains.price(outward, timeout: 1s) enter Outward }
  state Outward {
    on Trains.price::Quote(first) => {
      send Trains.price(${reverse}, timeout: 1s)
      enter Inward(first)
    }
    on Trains.price::TimedOut => enter Finished
  }
  state Inward(first) {
    on Trains.price::Quote(second) => {
      send Trains.book(outward, first, timeout: 1s)
      enter Booking
    }
    on Trains.price::TimedOut => enter Finished
  }
  state Booking {
    on Trains.book::{Booked | TimedOut | UncertainCrash} => enter Finished
  }
}`;

test("a return trip can intentionally reverse the route and use either quote", async t => {
  const save = fixture(t);
  for (const [which, age, state, line] of [["first", 1, "Outward", 10], ["second", 0, "Inward", 13]]) {
    const code = trips.replace("outward, first,", "outward, " + which + ",");
    const reversed = code.replace("book(outward,", "book(" + reverse + ",");
    const [equal, different] = which === "first" ? [code, reversed] : [reversed, code];
    assert.deepEqual(review(save(which + "Equal", equal)).crossedFields, []);
    const file = save(which, different);
    const [exchange] = review(file).crossedFields;
    assert.equal(exchange.later, age);
    assert.equal(exchange.receivedIn, state);
    assert.deepEqual(exchange.requestLines, [line]);
    assert.equal(exchange.request.attemptId, 2 - age);
    const [leg] = exchange.subjects;
    assert.deepEqual([leg.type, leg.earlier, leg.later], ["Leg", "journey", "route"]);
    assert.deepEqual(moves(leg), [["departure", "arrival"], ["arrival", "departure"]]);
    const { tripsMachine } = (await compile(gamma, file)).bindings;
    const calls = claims(tripsMachine, exchange);
    assert.equal(calls[2].code, exchange.trace[2 - age].event.payload);
    assert.notEqual(calls[2].code, exchange.trace[1 + age].event.payload);
    assert.equal(calls[2].route.departure, calls[1 - age].journey.arrival);
  }
});

test("one copied slot differs from an exchange of both slots, and ambiguous records are skipped", t => {
  const save = fixture(t);
  const back = trips.replace("book(outward,", "book(" + reverse + ",");
  const duplicate = back.replace("arrival: outward.departure }, first", "arrival: outward.arrival }, first");
  const [e] = review(save("reuse", duplicate)).crossedFields;
  assert.deepEqual(moves(e.subjects[0]), [["departure", "arrival"]]);
  const unrelated = back.replace("external Trains", "type Seat { departure: String, arrival: String }\nexternal Trains")
    .replace("route: Leg", "route: Seat").replace("book(Leg", "book(Seat");
  const ambiguous = back.replace("price(journey: Leg,", "price(journey: Leg, other: Leg,")
    .replaceAll("send Trains.price(", "send Trains.price(outward, ");
  for (const [i, source] of [unrelated, ambiguous].entries()) {
    const result = review(save("omit" + i, source));
    assert.ok(result.accepted > 0);
    assert.deepEqual(result.crossedFields, []);
  }
});

test("a transient marker stays out of the comparison even when the record has an alias", async t => {
  const file = fixture(t)("partial", `module Prints
version 1
type Sheet { recto: String, verso: String, marker: String }
type Preview = Sheet
event { Start(String) }
external Printer {
  send readonly preview(item: Preview, timeout: Duration) -> Shade(String) | TimedOut
  send print(art: Sheet, tone: String, timeout: Duration) -> Printed | TimedOut | UncertainCrash
}
states v1 { Waiting Reading Printing terminal Done }
machine Prints(front: String, back: String) uses Printer {
  init() => enter Waiting
  state Waiting {
    on Start(mark) => {
      send Printer.preview(Sheet { recto: front, verso: back, marker: mark }, timeout: 1s)
      enter Reading
    }
  }
  state Reading {
    ignore Start
    on Printer.preview::Shade(s) => {
      send Printer.print(Sheet { recto: back, verso: front, marker: "ready" }, s, timeout: 1s)
      enter Printing
    }
    on Printer.preview::TimedOut => enter Done
  }
  state Printing {
    ignore Start
    on Printer.print::{Printed | TimedOut | UncertainCrash} => enter Done
  }
}`);
  const [exchange] = review(file).crossedFields;
  const [sheet] = exchange.subjects;
  assert.equal(sheet.type, "Sheet");
  assert.deepEqual(moves(sheet), [["recto", "verso"], ["verso", "recto"]]);
  const { printsMachine } = (await compile(gamma, file)).bindings;
  const [{ item }, { art }] = claims(printsMachine, exchange);
  assert.notEqual(item.marker, art.marker);
  assert.equal(item.recto, art.verso);
  assert.equal(item.verso, art.recto);
});
