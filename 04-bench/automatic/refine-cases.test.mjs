// Exercise proof rules on smaller programs unrelated to the field examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };

function program(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-cases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sample.gamma");
  writeFileSync(path, source);
  const p = spawnSync(gamma, ["check", path], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  return path;
}

function compare(expected, before, after) {
  const p = spawnSync(gamma, ["refine", before, after, "--json"], { encoding: "utf8", timeout: 20_000 });
  assert.ifError(p.error);
  assert.equal(p.status, { proved: 0, changed: 1, unverified: 2 }[expected], p.stdout + p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.status, expected, p.stdout);
  assert.deepEqual(result.proven, expected === "proved" ? ["freshDecisionEquivalence"] : []);
  return result;
}

test("splitting disjoint handlers keeps every case body and timer transition", t => {
  const base = `module Sample
version 1
event { Reload Stop }
external Search { send readonly find(timeout: Duration) -> Hit | Miss | TimedOut }
states v1 { Active terminal Found terminal Stopped }
machine Sample() uses Search {
  init() => { send Search.find(timeout: 3s) enter Active }
  state Active after 4s => Expire {
    on Expire => enter Stopped
    on Stop => enter Stopped
    on Reload => enter Active
    on Search.find::Hit => enter Found
    on Search.find::{Miss | TimedOut} => enter Stopped
  }
}`;
  const split = base.replace("on Search.find::{Miss | TimedOut}",
    "on Search.find::TimedOut => enter Stopped\n    on Search.find::Miss");
  const a = program(t, base), b = program(t, split);
  const proof = compare("proved", a, b);
  assert.ok(proof.normalizations.includes("the grouping or order of disjoint handlers"));
  assert.equal(proof.commonDigest, compare("proved", b, a).commonDigest);
  compare("unverified", a, program(t, split.replace("Miss => enter Stopped", "Miss => enter Found")));
  compare("unverified", a, program(t, split.replace("Reload => enter Active", "Reload => stay Active")));
});

const queue = `module Sample
version 1
type Item { shelf: String, book: String }
type Pending { item: Item, reader: Option<String> }
event { Pick(String) Lend(String) }
external Log { emit moved(item: Item) }
states v1 { Waiting(Pending) terminal Sent(Item) }
machine Sample(first: Item, second: Item) uses Log {
  init() => enter Waiting(Pending { item: first, reader: None })
  state Waiting(p) {
    on Pick(id) => {
      match p.reader {
        None => stay Waiting(p with { reader: Some(id) })
        Some(previous) => stay Waiting(p)
      }
    }
    on Lend(book) => {
      if book != p.item.book { stay Waiting(p) }
      else { emit Log.moved(p.item) enter Sent(p.item) }
    }
  }
}`;

async function lend(file) {
  const { bindings: { sampleMachine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  const runner = createRunner(sampleMachine, store, { execEmit() {}, execSend: assert.fail });
  try {
    runner.create("a", { first: { book: "A", shelf: "A1" }, second: { book: "A", shelf: "A2" } });
    runner.dispatch("a", { kind: "Pick", payload: "student" });
    const interim = runner.getState("a").state;
    runner.dispatch("a", { kind: "Lend", payload: "A" });
    return { interim, final: runner.getState("a").state };
  } finally { store.close(); }
}

test("an alias saved and emitted after a reversed test uses the original record", async t => {
  const changed = queue.replace(
    "if book != p.item.book { stay Waiting(p) }\n      else { emit Log.moved(p.item) enter Sent(p.item) }",
    "if book == p.item.book { let copy = p.item emit Log.moved(copy) enter Sent(copy) } else { stay Waiting(p) }");
  const a = program(t, queue), b = program(t, changed);
  const proof = compare("proved", a, b);
  assert.ok(proof.normalizations.includes("an inverted equality branch"));
  assert.equal(proof.commonDigest, compare("proved", b, a).commonDigest);
  const expected = await lend(a);
  assert.deepEqual(await lend(b), expected);
  assert.equal(expected.final.value.shelf, "A1");
  const rebound = program(t, changed.replace("emit Log.moved(copy)", "emit Log.moved(copy) let copy = second"));
  compare("unverified", a, rebound);
  assert.equal((await lend(rebound)).final.value.shelf, "A2");
  compare("unverified", a, program(t, changed.replace("emit Log.moved(copy)", "emit Log.moved(second)")));
});

test("an update in a match copies every untouched field", async t => {
  const explicit = queue.replace("p with", "Pending").replace("reader: Some(id)", "item: p.item, reader: Some(id)");
  const a = program(t, queue), b = program(t, explicit);
  assert.ok(compare("proved", a, b).normalizations.includes("a record update with unchanged fields copied"));
  assert.deepEqual(await lend(a), await lend(b));
  const wrong = program(t, explicit.replace("item: p.item", "item: second"));
  compare("unverified", a, wrong);
  assert.equal((await lend(wrong)).interim.value.item.shelf, "A2");
});

test("total record comparisons can be split up, reordered and negated", async t => {
  const gate = body => program(t, queue
    .replace("event {", "fn differs(x: Item, y: Item) -> Bool { " + body + " }\nevent {")
    .replace("book != p.item.book", "differs(p.item, second)"));
  const a = gate("x != y"), b = gate("!(y.book == x.book && x.shelf == y.shelf)");
  const proof = compare("proved", a, b);
  assert.ok(proof.normalizations.includes("a helper comparing validated fields"));
  assert.equal(proof.commonDigest, compare("proved", b, a).commonDigest);
  assert.deepEqual(await lend(a), await lend(b));
  assert.equal((await lend(a)).final.tag, "Waiting");
  for (const body of ["x.book != y.book", "x.book != y.book && x.shelf != y.shelf"]) {
    const wrong = gate(body);
    compare("unverified", a, wrong);
    assert.equal((await lend(wrong)).final.tag, "Sent");
  }
});

test("a division can make left-to-right short-circuit order observable", async t => {
  const guard = body => program(t, queue
    .replace("event {", "fn guard(x: Item, n: Int) -> Bool { " + body + " }\nevent {")
    .replace("book != p.item.book", "guard(p.item, 0)"));
  const a = guard('x.book != "" || 1 / n == 3'), b = guard('1 / n == 3 || x.book != ""');
  compare("unverified", a, b);
  assert.equal((await lend(a)).final.tag, "Waiting");
  await assert.rejects(lend(b), { name: "ArithmeticError" });
});

test("extracting a record predicate preserves argument order and all validators", async t => {
  const base = queue.replace("book != p.item.book", 'book != p.item.book || p.item.shelf == ""');
  // Deliberately give both parameters names also used by other inputs.
  const extracted = queue
    .replace("event {", 'fn wrong(book: Item, p: String) -> Bool { p != book.book || book.shelf == "" }\nevent {')
    .replace("if book != p.item.book", "let reject = wrong(p.item, book) if reject");
  const a = program(t, base), b = program(t, extracted);
  assert.ok(compare("proved", a, b).normalizations.includes("an extracted test on validated values"));
  assert.deepEqual(await lend(a), await lend(b));
  for (const [type, arg, error] of [
    ["Int", "1 / 0", "ArithmeticError"],
    ["Other", "book", "RefinementError"],
  ]) {
    const withType = 'type Other = String where self != "A"\n';
    const before = program(t, base.replace("type Item", withType + "type Item"));
    const after = program(t, extracted.replace("type Item", withType + "type Item")
      .replace("p: String)", "p: String, other: " + type + ")")
      .replace("wrong(p.item, book)", "wrong(p.item, book, " + arg + ")"));
    compare("unverified", before, after);
    await assert.rejects(lend(after), { name: error });
  }
});

const gauge = `module Sample
version 1
type Height = Nat where self <= 1000000
type Reading { level: Height, accepted: Bool }
fn selected(r: Reading) -> Bool { r.accepted }
fn near(change: Int) -> Bool { change >= -2 && change <= 2 }
event { Cancel }
external Sensor {
  send readonly measure(timeout: Duration) -> Ready(Reading) | TimedOut lanes(red, blue)
}
states v1 { Active(Option<Height>) terminal Fine(Int) terminal Stop }
machine Sample() uses Sensor {
  init(start: Height) => {
    send Sensor.measure.red(timeout: 2s)
    enter Active(Some(start))
  }
  state Active(saved) {
    on Cancel => enter Stop
    on Sensor.measure.red::TimedOut => enter Stop
    on Sensor.measure.red::Ready(r) => {
      if selected(r) {
        match saved {
          None => enter Stop
          Some(previous) => {
            let change = r.level - previous
            if near(change) { enter Fine(change) } else { enter Stop }
          }
        }
      } else { enter Stop }
    }
  }
}`;

test("reply calculations use the selected match payload and check every eager argument", solver, t => {
  const a = program(t, gauge);
  const extracted = gauge.replace("event {", "fn delta(a: Height, b: Height) -> Int { a - b }\nevent {")
    .replace("r.level - previous", "delta(r.level, previous)");
  const b = program(t, extracted);
  const proof = compare("proved", a, b);
  assert.equal(proof.commonDigest, compare("proved", b, a).commonDigest);
  assert.deepEqual(proof.obligations.map(o => o.label), ["Active on Sensor.measure.red::Ready"]);
  const wrong = program(t, extracted.replace("a - b", "b - a"));
  assert.equal(compare("unverified", a, wrong).obligations[0].bothDefined, true);
  const trap = program(t, extracted.replace("b: Height)", "b: Height, discard: Int)")
    .replace("delta(r.level, previous)", "delta(r.level, previous, 1 / previous)"));
  assert.equal(compare("unverified", a, trap).obligations[0].bothDefined, false);
});

const squared = gauge.replace("change >= -2 && change <= 2", "change * change <= 4");

async function readGauge(file) {
  const { bindings: { sampleMachine: m, near } } = await compile(gamma, file);
  return { near, read(start, level) {
    const args = { start };
    m.protocol.arguments(args);
    const initial = m.init(args, () => 1, 0, {});
    m.protocol.decision(1, initial);
    const event = { kind: "Sensor.measure.red::Ready", payload: { level, accepted: true }, attemptId: 1 };
    m.protocol.event(event);
    const result = m.step(initial.nextState, event, assert.fail, 0, {});
    m.protocol.decision(1, result);
    return result.nextState;
  } };
}

test("checked call sites can prove more than the full helper domain", solver, async t => {
  const a = program(t, gauge), b = program(t, squared);
  const proof = compare("proved", a, b);
  assert.ok(proof.normalizations.includes("every use of near in its handler context"));
  assert.deepEqual(proof.obligations.map(o => o.status), ["proved"]);
  compare("proved", b, a);
  const old = await readGauge(a), next = await readGauge(b);
  assert.equal(old.near(100_000_000), false);
  assert.throws(() => next.near(100_000_000), { name: "ArithmeticError" });
  for (const start of [0, 2, 1_000_000]) {
    for (const level of [0, 1, 2, 3, 4, 5, 999_998, 1_000_000]) {
      assert.deepEqual(old.read(start, level), next.read(start, level));
    }
  }
  const wrong = program(t, squared.replace("<= 4", "< 4"));
  assert.equal(compare("unverified", a, wrong).obligations[0].bothDefined, true);
  assert.notDeepEqual(old.read(0, 2), (await readGauge(wrong)).read(0, 2));
  const wider = source => program(t, source.replace("1000000", "100000000"));
  const x = wider(gauge), y = wider(squared);
  const overflow = compare("unverified", x, y);
  assert.equal(overflow.obligations[0].bothDefined, false);
  assert.equal((await readGauge(x)).read(0, 100_000_000).tag, "Stop");
  const wide = await readGauge(y);
  assert.throws(() => wide.read(0, 100_000_000), { name: "ArithmeticError" });
});

test("a proof for one handler cannot erase a second use elsewhere", solver, t => {
  for (const extra of [
    source => source.replace("event { Cancel", "event { Manual(Int) Cancel")
      .replace("on Cancel", "on Manual(n) => { if near(n) { enter Fine(n) } else { enter Stop } }\n    on Cancel"),
    source => source.replace("send Sensor", "let unused = near(100000000) send Sensor"),
    source => source + "\nview v1 -> Bool { Active => near(100000000) Fine | Stop => false }",
    source => source + "\ncontract { enforce audit on Sensor.measure.red::Ready(r) => near(100000000) }",
  ]) {
    const a = program(t, extra(gauge)), b = program(t, extra(squared));
    compare("unverified", a, b);
    compare("unverified", b, a);
  }
});

test("the square stops being safe at the next possible input", solver, async t => {
  const bound = Math.floor(Math.sqrt(Number.MAX_SAFE_INTEGER));
  assert.equal(bound, 94_906_265);
  const at = (source, n) => program(t, source.replace("1000000", String(n)));
  const safe = at(squared, bound), wider = at(squared, bound + 1);
  compare("proved", at(gauge, bound), safe);
  const model = compare("unverified", at(gauge, bound + 1), wider);
  assert.equal(model.obligations[0].bothDefined, false);
  assert.equal((await readGauge(safe)).read(0, bound).tag, "Stop");
  const run = await readGauge(wider);
  assert.throws(() => run.read(0, bound + 1), { name: "ArithmeticError" });
  assert.throws(() => run.read(bound + 1, 0), { name: "ArithmeticError" });
  // An earlier test can limit the use even when the declared values are
  // wider. Bounding only the positive side still lets the negative one fail.
  const guarded = (source, test) => program(t, source.replace("1000000", "100000000")
    .replace("if near(change)", "if " + test + " { enter Stop } else if near(change)"));
  const both = "change < -1000000 || change > 1000000", positive = "change > 1000000";
  compare("proved", guarded(gauge, both), guarded(squared, both));
  compare("unverified", guarded(gauge, positive), guarded(squared, positive));
});

test("changing a declaration cannot borrow the old input bound", solver, t => {
  const a = program(t, gauge);
  for (const candidate of [
    squared.replace("1000000", "100000000"),
    squared.replace("Option<Height>", "Option<Int>"),
    squared.replace("level: Height", "level: Int"),
    squared.replace("change: Int", "change: Height"),
  ]) {
    const b = program(t, candidate);
    compare("unverified", a, b);
    compare("unverified", b, a);
  }
});

test("neither a duplicate match arm nor an ambiguous handler reaches proof", t => {
  const a = program(t, gauge);
  for (const [code, source] of [
    ["E0606", squared.replace("Some(previous)", "Some(y) => enter Stop Some(previous)")],
    ["E0608", squared.replace("on Cancel", "on Cancel => enter Stop on Cancel")],
    ["E0111", squared.replace("level: Height", "level_id: Height, levelId: Int, level: Height")],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), "gamma-invalid-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "sample.gamma");
    writeFileSync(path, source);
    const p = spawnSync(gamma, ["check", path], { encoding: "utf8" });
    assert.equal(p.status, 1);
    assert.match(p.stderr, new RegExp(code));
    assert.match(compare("unverified", a, path).error, new RegExp(code));
  }
});

const invoice = `module Invoice
version 1
type Count = Nat where self <= 100
type Cents = Nat where self <= 10000
type Row { number_of_units: Count, unit_price: Cents, tax_free: Bool }
fn subtotal(row: Row) -> Nat {
  let net = row.number_of_units * row.unit_price
  if row.tax_free { net } else { net + 5 }
}
event { Scan(Row) }
states v1 { Open terminal Billed(Nat) }
machine Invoice {
  init() => enter Open
  state Open { on Scan(item) => enter Billed(subtotal(item)) }
}`;
const factored = invoice.replace(/let net = [^]*?\n\}/,
  "let levy = if !row.tax_free { 5 } else { 0 }\n  levy + row.unit_price * row.number_of_units\n}");

test("flat helper arguments preserve each member's domain and wire name", solver, t => {
  const a = program(t, invoice), b = program(t, factored);
  for (const [s, d] of [[a, b], [b, a]]) {
    const proof = compare("proved", s, d);
    assert.deepEqual(proof.obligations.map(o => [o.label, o.status]), [["subtotal", "proved"]]);
  }
  for (const changed of [
    factored.replace("{ 5 }", "{ 6 }"),
    factored.replace("* row.number_of_units", "* row.unit_price"),
    factored.replace("let levy =", "let unused = 1 / row.number_of_units\n  let levy ="),
    factored.replace("<= 10000", "< 10000"),
    factored.replace("number_of_units: Count", "number_of_units: Cents"),
  ]) {
    const c = program(t, changed);
    compare("unverified", a, c);
    compare("unverified", c, a);
  }
});

test("record helper proofs cannot skip overflow, result validation or an empty field domain", solver, t => {
  for (const edit of [
    s => s.replace("Nat where self <= 100", "Nat"),
    s => s.replace("-> Nat", "-> Cents"),
    s => s.replace("Nat where self <= 100", "Nat where self < 0"),
    s => s.replace("type Row {", "type Empty = Nat where self < 0\ntype Row { absent: Empty,"),
  ]) {
    const a = program(t, edit(invoice)), b = program(t, edit(factored));
    compare("unverified", a, b);
    compare("unverified", b, a);
  }
});

const checkout = invoice.slice(0, invoice.indexOf("event {")) + `
fn allowance(cap: Cents) -> Nat { cap + 1 }
event { Scan { row: Row } }
states v1 { Open terminal Accepted(Nat) terminal Denied }
machine Invoice(cap: Cents) {
  init() => enter Open
  state Open {
    on Scan(scan) => {
      let item = scan.row
      if subtotal(item) < allowance(cap) { enter Accepted(cap) }
      else { enter Denied }
    }
  }
}`;
const extract = s => s.replace("if subtotal(item) < allowance(cap)", "let quote = allowance(cap) if subtotal(item) < quote");

async function bill(file, extra = {}) {
  const { bindings: { invoiceMachine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "billing", nowMs: () => 0 });
  const runner = createRunner(invoiceMachine, store, { execEmit() {}, execSend: assert.fail });
  try {
    runner.create("bill", { cap: 10000 });
    const row = { numberOfUnits: 0, unitPrice: 100, taxFree: false };
    return runner.dispatch("bill", { kind: "Scan", payload: { row, ...extra } }).state;
  } finally { store.close(); }
}

test("a total helper may cross a second call even if that call can still reject", solver, async t => {
  for (const [source, error] of [
    [checkout, null],
    [checkout.replace("cap: Cents) -> Nat", "cap: Cents) -> Cents"), "RefinementError"],
    [checkout.replace("row.number_of_units * row.unit_price", "row.unit_price / row.number_of_units"), "ArithmeticError"],
  ]) {
    const a = program(t, source), b = program(t, extract(source));
    for (const [s, d] of [[a, b], [b, a]]) {
      const result = compare("proved", s, d);
      assert.deepEqual(result.obligations.map(x => [x.label, x.status]), [["first error from subtotal and allowance", "proved"]]);
      assert.ok(result.normalizations.includes("a strict comparison preserving the first public error"));
    }
    if (!error) assert.deepEqual(await bill(a), await bill(b));
    else for (const file of [a, b]) await assert.rejects(bill(file), { name: error });
  }
});

test("two partial calls can swap the first observed error", solver, async t => {
  const left = checkout.replace("cap: Cents) -> Nat", "cap: Cents) -> Cents")
    .replace("row.number_of_units * row.unit_price", "row.unit_price / row.number_of_units");
  const a = program(t, left), b = program(t, extract(left));
  for (const order of [[a, b], [b, a]]) {
    const { change } = compare("changed", ...order);
    assert.equal(change.input.init.cap, 10000);
    assert.equal(change.event.payload.row.numberOfUnits, 0);
    assert.equal(change.rolledBack, true);
  }
  await assert.rejects(bill(a), { name: "ArithmeticError" });
  await assert.rejects(bill(b), { name: "RefinementError" });
});

test("a validator on the first argument and an escaping name constrain extraction", solver, async t => {
  const narrow = checkout.replace("fn allowance", "type Positive = Nat where self > 0\nfn positive(n: Positive) -> Nat { n }\nfn allowance")
    .replace("{ cap + 1 }", "{ 1 / (cap - cap) }");
  const use = source => source.replace("subtotal(item)", "positive(item.number_of_units)");
  const c = program(t, use(narrow)), d = program(t, use(extract(narrow)));
  compare("unverified", c, d);
  await assert.rejects(bill(c), { name: "RefinementError" });
  await assert.rejects(bill(d), { name: "ArithmeticError" });
  const a = program(t, checkout);
  const escaped = program(t, extract(checkout).replace("enter Accepted(cap)", "enter Accepted(quote)"));
  compare("unverified", a, escaped);
  assert.notDeepEqual(await bill(a), await bill(escaped));
  const earlier = checkout.replace("let item =", "let quote = cap let item =")
    .replace("enter Accepted(cap)", "enter Accepted(quote)");
  const e = program(t, earlier), f = program(t, extract(earlier));
  compare("unverified", e, f);
  assert.notDeepEqual(await bill(e), await bill(f));
});

test("a strict order argument must never justify eager evaluation on a short circuit", solver, async t => {
  const source = checkout.replace("fn allowance", "fn exempt(row: Row) -> Bool { row.tax_free }\nfn allowance")
    .replace("-> Nat { cap + 1 }", "-> Bool { 1 / (cap - cap) == 0 }")
    .replace("if subtotal(item) <", "if exempt(item) &&");
  const moved = source.replace("if exempt(item) && allowance(cap)", "let decision = allowance(cap) if exempt(item) && decision");
  const a = program(t, source), b = program(t, moved);
  compare("unverified", a, b);
  assert.equal((await bill(a)).tag, "Denied");
  await assert.rejects(bill(b), { name: "ArithmeticError" });
});

test("reconstructing a record after a validated read loses its field guarantees", solver, async t => {
  const rebuilt = checkout.replace("{ cap + 1 }", "{ 1 / (cap - cap) }")
    .replace("let item = scan.row", `let item = scan.row
      let item = Row { number_of_units: item.number_of_units + 101, unit_price: item.unit_price, tax_free: item.tax_free }`);
  const a = program(t, rebuilt), b = program(t, extract(rebuilt));
  compare("unverified", a, b);
  compare("unverified", b, a);
  await assert.rejects(bill(a), { name: "RefinementError" });
  await assert.rejects(bill(b), { name: "ArithmeticError" });
});

test("independent helper parameters may share names and fail on disjoint values", solver, async t => {
  const left = checkout.replace("row.number_of_units * row.unit_price", "row.unit_price / row.number_of_units")
    .replace("fn allowance(cap: Cents) -> Nat { cap + 1 }",
      "type Positive = Nat where self > 0\nfn allowance(row: Row) -> Positive { 100 - row.number_of_units }")
    .replace("Scan { row: Row }", "Scan { row: Row, policy: Row }");
  const call = s => s.replace("allowance(cap)", "allowance(scan.policy)");
  const a = program(t, call(left)), b = program(t, call(extract(left)));
  const report = compare("changed", a, b);
  assert.equal(report.change.event.payload.row.numberOfUnits, 0);
  assert.equal(report.change.event.payload.policy.numberOfUnits, 100);
  assert.equal(report.obligations[0].status, "model");
  assert.equal(report.obligations[0].assignment["first.row.numberOfUnits"], 0);
  assert.equal(report.obligations[0].assignment["second.row.numberOfUnits"], 100);
  const extra = { policy: { numberOfUnits: 100, unitPrice: 100, taxFree: true } };
  await assert.rejects(bill(a, extra), { name: "ArithmeticError" });
  await assert.rejects(bill(b, extra), { name: "RefinementError" });
});

const library = `module Sample
version 1
type Amount = Nat where self > 0
type Code = String where self != "bad"
type Book { title: String, volume: Amount }
type Loan { code: String, book: Book }
type Status = Lent(Loan) | Refused | Missing
fn issue(code: String, book: Book) -> Status { Lent(Loan { code: code, book: book }) }
event { Approved(String) Denied }
states v1 { Waiting(Book) terminal Done(Status) }
machine Sample(item: Book) {
  init() => enter Waiting(item)
  state Waiting(book) {
    on Approved(code) => enter Done(issue(code, book))
    on Denied => enter Done(Refused)
  }
}`;

// Deliberately swap the names of the caller's book and code in the helper.
const wrapped = library.replace("event {", `fn decide(code: Book, entry: Option<String>) -> Status {
  match entry { Some(book) => issue(book, code) None => Refused }
}
event {`).replace("Done(issue(code, book))", "Done(decide(book, Some(code)))")
  .replace("Done(Refused)", "Done(decide(book, None))");

async function issue(file, code) {
  const { bindings: { sampleMachine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  const runner = createRunner(sampleMachine, store, { execEmit: assert.fail, execSend: assert.fail });
  try {
    runner.create("a", { item: { title: "ABC", volume: 2 } });
    runner.dispatch("a", code === undefined ? { kind: "Denied" } : { kind: "Approved", payload: code });
    return runner.getState("a").state.value;
  } finally { store.close(); }
}

test("known Option cases retain the selected call, its arguments and its result", async t => {
  const a = program(t, library), b = program(t, wrapped);
  const proof = compare("proved", a, b);
  assert.deepEqual(proof.normalizations, ["a helper matching a known Option constructor"]);
  assert.equal(proof.commonDigest, compare("proved", b, a).commonDigest);
  for (const file of [a, b]) {
    assert.deepEqual(await issue(file, "loan-9"), { tag: "Lent", value: { code: "loan-9", book: { title: "ABC", volume: 2 } } });
    assert.deepEqual(await issue(file), { tag: "Refused" });
  }
  for (const [text, code] of [
    [wrapped.replace("Some(code)", "Some(book.title)"), "loan-9"],
    [wrapped.replace("Some(code)", "None"), "loan-9"],
    [wrapped.replace("None => Refused", "None => Missing"), undefined],
    [wrapped.replace("issue(book, code)", 'if book == "rare" { Missing } else { issue(book, code) }'), "rare"],
  ]) {
    const wrong = program(t, text);
    compare("unverified", a, wrong);
    compare("unverified", wrong, a);
    assert.notDeepEqual(await issue(wrong, code), await issue(a, code));
  }
});

test("the Option helper cannot hide an eager failure or remove the selected call's validator", async t => {
  const a = program(t, library);
  for (const [text, code, name] of [
    [wrapped.replace("Option<String>", "Option<Code>"), "bad", "RefinementError"],
    [wrapped.replace("decide(book, None)", "decide(book with { volume: book.volume - book.volume }, None)"),
      undefined, "RefinementError"],
    [wrapped.replace("entry: Option<String>", "entry: Option<String>, discard: Int")
      .replace("decide(book, None)", "decide(book, None, 1 / 0)")
      .replace("decide(book, Some(code))", "decide(book, Some(code), 3)"), undefined, "ArithmeticError"],
  ]) {
    const trap = program(t, text);
    compare("unverified", a, trap);
    compare("unverified", trap, a);
    await issue(a, code);
    await assert.rejects(issue(trap, code), { name });
  }
  const [before, after] = [library, wrapped].map(text => program(t, text.replace("issue(code: String", "issue(code: Code")));
  compare("proved", before, after);
  for (const file of [before, after]) await assert.rejects(issue(file, "bad"), { name: "RefinementError" });
});
