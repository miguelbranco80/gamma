import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function program(t, source, library) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-reply-fields-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (library) writeFileSync(join(dir, "protocol.gamma"), library);
  const file = join(dir, "app.gamma");
  writeFileSync(file, source);
  return file;
}

function analyze(file) {
  const p = invoke(dirname(file), gamma, ["verify", file, "--automatic", "--json"]);
  assert.equal(p.status, 0, p.stderr + p.stdout);
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, "analyzed");
  return report.requestSources.replyData;
}

const warehouse = `module Shipment
version 1
type Hold { reservation_id: String, quantity: Nat }
external Warehouse {
  send reserve(order: String, quantity: Nat, timeout: Duration) -> Held(Hold) | TimedOut | UncertainCrash
  send ship(reservation_id: String, quantity: Nat, timeout: Duration) -> Shipped | TimedOut | UncertainCrash
}
event { Refresh Pack }
states v1 { Reserving Staged(Hold) Shipping(Hold) terminal Sent(Hold) terminal Manual }
machine Shipment(order: String, requested: Nat) uses Warehouse {
  init() => { send Warehouse.reserve(order, requested, timeout: 5s) enter Reserving }
  state Reserving {
    ignore Refresh, Pack
    on Warehouse.reserve::Held(offer) => { let h = offer let copy = h enter Staged(copy) }
    on Warehouse.reserve::{TimedOut | UncertainCrash} => enter Manual
  }
  state Staged(stock) {
    on Refresh => { let x = stock stay Staged(x) }
    on Pack => { send Warehouse.ship(stock.reservation_id, requested, timeout: 5s) enter Shipping(stock) }
  }
  state Shipping(held) {
    ignore Refresh, Pack
    on Warehouse.ship::Shipped => enter Sent(held)
    on Warehouse.ship::{TimedOut | UncertainCrash} => enter Manual
  }
}
view v1 -> String {
  Reserving => "pending" Staged => "held" Shipping => "shipping" Manual => "review"
  Sent(held) => held.reservation_id
}`;

const reports = `module Export
version 1
external Reports {
  send readonly prepare(case_id: String, timeout: Duration) -> Ready { document_id: String, recipient: String } | TimedOut
  send deliver(document_id: String, recipient: String, timeout: Duration) -> Delivered | TimedOut | UncertainCrash
}
states v1 { Preparing Delivering terminal Sent terminal Manual }
machine Export(case_id: String, requester: String) uses Reports {
  init() => { send Reports.prepare(case_id, timeout: 5s) enter Preparing }
  state Preparing {
    on Reports.prepare::Ready(report) => {
      let copy = report
      send Reports.deliver(copy.document_id, requester, timeout: 5s)
      enter Delivering
    }
    on Reports.prepare::TimedOut => enter Manual
  }
  state Delivering {
    on Reports.deliver::Delivered => enter Sent
    on Reports.deliver::{TimedOut | UncertainCrash} => enter Manual
  }
}`;

// Supply both replies to claimed commands. Observe the stored state and the
// next queued body independently of any inferred field names or samples.
function run(machine, init, request, answer, events, write, finish, Store = SqliteGammaStore) {
  const db = new Store({ dbPath: ":memory:", bootId: "trial", nowMs: () => 0 });
  try {
    db.createInstance(machine, "job", init);
    function claim(kind) {
      const calls = db.claimPendingOutbox("job", 0, machine.protocol.command);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].kind, kind);
      return calls[0];
    }
    function deliver({ kind, attemptId, claimGen }, tag, payload) {
      const step = db.dispatchEvent(machine, "job", {
        kind: kind + "::" + tag, attemptId, claimGen, ...(payload === undefined ? {} : { payload }),
      });
      assert.ok(step.accepted && !step.duplicate);
    }
    const first = claim(request);
    deliver(first, answer.tag, answer.value);
    for (const kind of events) assert.ok(db.dispatchEvent(machine, "job", { kind }).accepted);
    const second = claim(write);
    deliver(second, finish);
    return { first: first.payload, second: second.payload, state: db.getState("job").state };
  } finally { db.close(); }
}

test("a warehouse can reserve fewer items while shipping still uses the quantity requested", async t => {
  const corrected = warehouse.replace("stock.reservation_id, requested", "stock.reservation_id, stock.quantity");
  for (const code of [warehouse, corrected]) {
    const file = program(t, code);
    const facts = analyze(file);
    assert.equal(facts.recordsExamined, 1);
    assert.deepEqual(facts.onlyCopies, []);
    assert.deepEqual(facts.unusedFields, code === corrected ? [] : [{
      reply: "Warehouse.reserve::Held", receivedIn: "Reserving", line: 14,
      savedIn: ["Sent", "Shipping", "Staged"], read: ["reservation_id"], unused: ["quantity"],
    }]);
    const review = invoke(dirname(file), gamma, ["review", file]);
    assert.equal(review.status, 0, review.stderr);
    if (code === corrected) assert.doesNotMatch(review.stdout, /leave quantity unused/);
    else assert.match(review.stdout, /Warehouse\.reserve::Held at L14 in Reserving, decisions and views read reservation_id and leave quantity unused\./);
    const { shipmentMachine, shipmentViews } = (await compile(gamma, file)).bindings;
    for (const quantity of [2, 7]) {
      const value = { reservationId: "H23", quantity };
      const observed = run(shipmentMachine, { order: "O12", requested: 12 }, "Warehouse.reserve",
        { tag: "Held", value }, ["Refresh", "Pack"], "Warehouse.ship", "Shipped");
      assert.deepEqual(observed.first, { order: "O12", quantity: 12 });
      assert.deepEqual(observed.second, { reservationId: "H23", quantity: code === corrected ? quantity : 12 });
      assert.deepEqual(observed.state, { tag: "Sent", value });
      assert.equal(shipmentViews.v1(observed.state), "H23");
    }
  }
});

test("an inline report reply supplies the document ID while delivery still goes to the requester", async t => {
  const corrected = reports.replace("copy.document_id, requester", "copy.document_id, copy.recipient");
  for (const code of [reports, corrected]) {
    const file = program(t, code);
    const review = invoke(dirname(file), gamma, ["review", file, "--json"]);
    assert.equal(review.status, 0, review.stderr);
    const facts = JSON.parse(review.stdout).evidence.current.requestSources.replyData;
    assert.equal(facts.recordsExamined, 1);
    assert.deepEqual(facts.unusedFields, code === corrected ? [] : [{
      reply: "Reports.prepare::Ready", receivedIn: "Preparing", line: 11,
      savedIn: [], read: ["document_id"], unused: ["recipient"],
    }]);
    const { exportMachine } = (await compile(gamma, file)).bindings;
    function deliver(recipient, Store) {
      const observed = run(exportMachine, { caseId: "C1", requester: "Agent" }, "Reports.prepare",
        { tag: "Ready", value: { documentId: "D2", recipient } }, [], "Reports.deliver", "Delivered", Store);
      assert.deepEqual(observed.first, { caseId: "C1" });
      assert.deepEqual(observed.state, { tag: "Sent" });
      assert.deepEqual(observed.second, { documentId: "D2", recipient: code === corrected ? recipient : "Agent" },
        "wrong queued recipient");
    }
    for (const recipient of ["Kim", "Ana"]) deliver(recipient);

    // A host changing the command after the decision defeats the expected trace.
    class StaleAddress extends SqliteGammaStore {
      dispatchEvent(...args) {
        const result = super.dispatchEvent(...args);
        this.db.exec("UPDATE outbox SET payload_json = json_set(payload_json, '$.recipient', 'Old') WHERE kind = 'Reports.deliver'");
        return result;
      }
    }
    assert.throws(() => deliver("Kim", StaleAddress), /wrong queued recipient/);
  }
});

test("any branch, any view or a possible whole-record use can suppress a field finding", t => {
  const inspect = code => analyze(program(t, code)).unusedFields;
  const helper = warehouse.replace("event {", "fn number(h: Hold) -> String { h.reservation_id }\nevent {");
  const secondView = `\nview v2 -> Nat {
    Reserving | Staged | Shipping | Manual => 0
    Sent(answer) => if true { 0 } else { let copy = answer copy.quantity }
  }`;
  for (const code of [
    warehouse + secondView,
    warehouse.replace("stay Staged(x)", "if x.quantity == 0 { enter Manual } else { stay Staged(x) }"),
    warehouse.replace("stay Staged(x)", 'stay Staged(x with { reservation_id: "fixed" })'),
    helper.replace("stock.reservation_id", "number(stock)"),
    helper.replace("held.reservation_id", "number(held)"),
    warehouse.split("view v1")[0], // Unprojected terminal result.
    `module Lookup
version 1
type Report { document_id: String, recipient: String }
external Reports {
  send readonly prepare(case_id: String, timeout: Duration) -> Ready(Report) | TimedOut
}
task Lookup(case_id: String) -> Report uses Reports {
  let result: Report = await Reports.prepare(case_id, timeout: 1s) as Preparing {
    Ready(report) => resume report
    TimedOut => retry
  }
  return result
}
view v1 -> String {
  Preparing => "pending"
  Returned(report) => report.document_id
}`, // The task also returns the complete record.
  ]) assert.deepEqual(inspect(code), [], code);
  const projected = helper.replace("number(h: Hold) -> String { h.reservation_id }", "number(id: String) -> String { id }")
    .replace("stock.reservation_id", "number(stock.reservation_id)");
  assert.deepEqual(inspect(projected)[0].unused, ["quantity"]);
});

test("each handler has independent reads even when a later reply shadows the first", t => {
  const permits = readFileSync(join(import.meta.dirname, "permits.gamma"), "utf8")
    .replace("grant_id: String", "grant_id: String, recipient: String");
  const both = permits.replace("choose(first, second)", "first.grant_id + second.recipient");
  const inspect = code => analyze(program(t, code));
  assert.deepEqual(inspect(permits).unusedFields, []); // A helper might inspect either record.
  assert.deepEqual(inspect(both).unusedFields.map(r => [r.receivedIn, r.read, r.unused]), [
    ["Checking", ["grant_id"], ["recipient"]],
    ["Again", ["recipient"], ["grant_id"]],
  ]);
  const shadow = inspect(both.replace("Approved(second)", "Approved(first)").replace("second.recipient", "first.recipient"));
  assert.deepEqual(shadow.unusedFields, []);
  assert.deepEqual(shadow.onlyCopies.map(r => r.receivedIn), ["Checking"]);
});

test("a later notification can use the other field of a saved inline reply", t => {
  const saved = reports.replace("Preparing Delivering terminal", "Preparing Delivering { document_id: String, recipient: String } terminal")
    .replace("enter Delivering", "enter Delivering(copy)")
    .replace("state Delivering {", "state Delivering(saved) {");
  const [row] = analyze(program(t, saved)).unusedFields;
  assert.deepEqual(row.savedIn, ["Delivering"]);
  assert.deepEqual(row.unused, ["recipient"]);
  const notify = saved.replace("external Reports {", "external Reports { emit notify(recipient: String)")
    .replace("=> enter Sent", "=> { emit Reports.notify(saved.recipient) enter Sent }");
  assert.deepEqual(analyze(program(t, notify)).unusedFields, []);
});

test("imported record aliases retain source names, and nested projections read the top-level field", t => {
  const lib = `module Stock
version 1
type Item { reference: String, colour: String }
type Allocation { reservation_id: String, quantity: Nat, item: Item }
type Offer = Allocation`;
  const code = warehouse.replace(/^type Hold .*/m, 'use "./protocol.gamma"\ntype Hold = Offer')
    .replace("held.reservation_id", "held.item.reference");
  const [row] = analyze(program(t, code, lib)).unusedFields;
  assert.deepEqual(row.read, ["reservation_id", "item"]);
  assert.deepEqual(row.unused, ["quantity"]);
});

test("the publishing task checks two reply fields only in separate owner rules", t => {
  const source = "04-bench/exp5-publish/publish.gamma";
  const path = resolve(import.meta.dirname, "../..", source);
  for (const file of [path, program(t, stripped(source), stripped("04-bench/exp5-publish/protocol.gamma"))]) {
    const facts = analyze(file);
    assert.match(facts.scope, /owner rules/);
    const text = invoke(process.cwd(), gamma, ["review", file]).stdout;
    assert.match(text, /read accepted, revision and leave change, previous unused/);
    if (file === path) assert.match(text, /Separate runtime rules on Catalog.publish::Decided .*own_revision at L34, decision_matches at L35/);
    else assert.doesNotMatch(text, /Separate runtime rules/);
    assert.deepEqual(facts.unusedFields, [{
      reply: "Catalog.publish::Decided", receivedIn: "Committing", line: 24, savedIn: [],
      read: ["accepted", "revision"], unused: ["change", "previous"],
    }]);
  }
});

test("an inline reply with no reads is still visible when the operation uses a named lane", t => {
  const lane = reports.replace("} | TimedOut", "} | TimedOut lanes(first, second)")
    .replaceAll("Reports.prepare", "Reports.prepare.first")
    .replace("copy.document_id", "case_id");
  const file = program(t, lane);
  const r = analyze(file);
  assert.deepEqual(r.unusedFields.map(row => [row.reply, row.read, row.unused]), [
    ["Reports.prepare.first::Ready", [], ["document_id", "recipient"]],
  ]);
  const text = invoke(process.cwd(), gamma, ["review", file]).stdout;
  assert.match(text, /no decision or view reads document_id, recipient/);
});
