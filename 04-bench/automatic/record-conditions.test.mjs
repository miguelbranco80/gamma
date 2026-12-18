import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const archive = `module Archive
version 1
type Rows = Nat where self <= 800
type Label { collection_id: String, rows: Rows, indexed: Bool }
external Scanner { send readonly get(key: String, timeout: Duration) -> Read(Label) | TimedOut }
states v1 { Checking(Label) terminal Accepted(Label) terminal Rejected }
machine Archive(original: Label) uses Scanner {
  init() => { send Scanner.get(original.collection_id, timeout: 1s) enter Checking(original) }
  state Checking(left) {
    on Scanner.get::Read(right) => {
      if left == right { enter Accepted(right) } else { enter Rejected }
    }
    on Scanner.get::TimedOut => enter Rejected
  }
}`;

function example(t, source, modules = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-record-conditions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(modules)) writeFileSync(join(dir, name), text);
  const file = join(dir, "main.gamma");
  writeFileSync(file, source);
  return { file, plan: inductionPlan(gamma, file) };
}

function answers(plan, h, tests) {
  const input = plan.smt + "(assert (and " + h.domain + " " + h.valid + "))\n" +
    tests.map(s => "(push 1)\n(assert " + s + ")\n(check-sat)\n(pop 1)\n").join("");
  return execFileSync("z3", ["-in", "-smt2"], { input, encoding: "utf8", timeout: 5000 }).trim().split(/\r?\n/);
}

function exactly(plan, h, fields, accepted = "Accepted") {
  const a = h.routes.find(r => r.to === accepted).when;
  const b = h.routes.find(r => r.to === "Rejected").when;
  const parts = fields.map(key => "(= " + h.vars["input." + key] + " " + h.vars["saved." + key] + ")");
  const same = "(and " + parts.join(" ") + ")";
  assert.deepEqual(answers(plan, h, [a, b, "(not (= " + a + " " + same + "))", "(not (= " + b + " (not " + same + ")))"]),
    ["sat", "sat", "unsat", "unsat"]);
}

function inspect(machine, original, reply) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "single", nowMs: () => 0 });
  const runner = createRunner(machine, store, { execEmit() {}, execSend: assert.fail });
  try {
    runner.create("one", { original });
    const [claim] = store.claimPendingOutbox("one", 0, machine.protocol.command);
    return runner.dispatch("one", { kind: "Scanner.get::Read", payload: reply,
      attemptId: claim.attemptId, claimGen: claim.claimGen }).state.tag;
  } finally { store.close(); }
}

const first = { collectionId: "june", rows: 431, indexed: true };
const second = { collectionId: "july", rows: 432, indexed: false };
const fields = ["collection_id", "rows", "indexed"];

test("the actual remote response must preserve every field promised by the branch", async t => {
  for (const full of [true, false]) {
    const source = full ? archive : archive.replace("left == right", "left.rows == right.rows");
    const { file, plan } = example(t, source);
    const [h] = plan.handlers.filter(h => h.event === "Scanner.get::Read");
    const expected = full ? fields : ["rows"];
    exactly(plan, h, expected);
    const report = sourceFacts(gamma, file);
    assert.equal(report.status, "proved", report.error);
    const facts = report.states.find(s => s.tag === "Accepted").facts;
    for (const key of fields) {
      assert.equal(facts.some(f => f.a === "saved." + key && f.op === "==" && f.b === "start.original." + key),
        expected.includes(key));
    }
    const { bindings } = await compile(gamma, file);
    for (let mask = 0; mask < 8; mask++) {
      const reply = Object.fromEntries(Object.keys(first).map((key, i) => [key, ((mask >> i) & 1 ? second : first)[key]]));
      const valid = full ? mask === 0 : reply.rows === first.rows;
      assert.equal(inspect(bindings.archiveMachine, first, reply), valid ? "Accepted" : "Rejected");
    }
  }
});

test("same text and line with different operand types use their own checked declarations", t => {
  const source = `module Double
version 1
type Shelf { row_id: Int, bay: String }
type Parcel { chilled: Bool, weight: Nat, customer: String }
event { Locate(Shelf) Receive(Parcel) }
states v1 { Initial(Shelf) Later(Parcel) terminal Done terminal Rejected }
machine Double(place: Shelf, contents: Parcel) {
  init() => enter Initial(place)
  state Initial(a) { ignore Receive on Locate(b) => { if a == b { enter Later(contents) } else { enter Rejected } } } state Later(a) { ignore Locate on Receive(b) => { if a == b { enter Done } else { enter Rejected } } }
}`;
  const { file, plan } = example(t, source);
  assert.deepEqual(inductionPlan(gamma, file), plan, "pointer identity must never escape into the exported model");
  const [, one, two] = plan.handlers;
  assert.equal(one.line, two.line);
  exactly(plan, one, ["row_id", "bay"], "Later");
  exactly(plan, two, ["chilled", "weight", "customer"], "Done");
});

test("nested records, aliases, helper parameters and the negated branch retain all members", async t => {
  const types = `type Class { dry: Bool, location_code: String }
type Copy = Class
type Label { collection_id: String, rows: Rows, indexed: Bool, review: Copy }`;
  const source = archive.replace(/^type Label .+$/m, types)
    .replace("external Scanner", "fn changed(a: Label, b: Label) -> Bool { let original = a original != b }\nexternal Scanner")
    .replace("left == right { enter Accepted(right) } else { enter Rejected }",
      "changed(left, right) { enter Rejected } else { enter Accepted(right) }");
  const { file, plan } = example(t, source);
  exactly(plan, plan.handlers[1], [...fields, "review.dry", "review.location_code"]);
  const { bindings } = await compile(gamma, file);
  const a = { ...first, review: { dry: true, locationCode: "x" } };
  assert.equal(inspect(bindings.archiveMachine, a, structuredClone(a)), "Accepted");
  const b = { ...a, review: { ...a.review, locationCode: "y" } };
  assert.equal(inspect(bindings.archiveMachine, a, b), "Rejected");
});

test("a record comparison inside another module keeps its own typed scope", t => {
  const library = "module Shared\nversion 1\n" + archive.slice(archive.indexOf("type Rows"), archive.indexOf("external")) +
    "fn agrees(a: Label, b: Label) -> Bool { a == b }";
  const source = archive.replace(/type Rows[^]*?external Scanner/, 'use "./shared.gamma"\nexternal Scanner')
    .replace("left == right", "Shared.agrees(left, right)");
  const { plan } = example(t, source, { "shared.gamma": library });
  exactly(plan, plan.handlers[1], fields);
});

test("two constructed members must still be compared even though the scalar model can equate them", async t => {
  const partial = archive.replace("if left == right", `let a = left with { collection_id: left.collection_id + "x" }
      let b = right with { collection_id: right.collection_id + "y" }
      if a == b`);
  const {plan,file}=example(t,partial);
  const h=plan.handlers[1], [yes,no]=h.routes.map(r=>r.when);
  assert.equal(plan.guards.checked,1);
  assert.equal(plan.guards.rows[0].text,"consistent concatenations");
  const equal=fields.map(k=>"(= "+h.vars["saved."+k]+" "+h.vars["input."+k]+")");
  // Equal input records leave the constructed IDs free in the scalar
  // model. Neither branch may be removed, even on identical arguments.
  assert.deepEqual(answers(plan,h,[yes,no].map(c=>"(and "+c+" "+equal.join(" ")+")")),["sat","sat"]);
  const {bindings:{archiveMachine:m}}=await compile(gamma,file);
  assert.equal(inspect(m,first,structuredClone(first)),"Rejected");
  const {file:matching}=example(t,partial.replace('+ "y"','+ "x"'));
  const {bindings:{archiveMachine:ok}}=await compile(gamma,matching);
  assert.equal(inspect(ok,first,structuredClone(first)),"Accepted");
});

test("a named sum or a projection limit never imply equality",t=>{
  const sum = archive.replace("type Label", "type Format = Full | Delta\ntype Label")
    .replace("indexed: Bool", "indexed: Bool, format: Format");
  const wide = archive.replace("indexed: Bool", "indexed: Bool, " +
    Array.from({ length: 65 }, (_, i) => "col" + i + ": Bool").join(", "));
  for (const source of [sum, wide]) {
    const { plan } = example(t, source);
    assert.ok(plan.gaps.some(g => g.startsWith("Either test result")), JSON.stringify(plan.gaps));
    assert.deepEqual(plan.handlers[1].routes.map(r => r.when), ["true", "true"]);
  }
});

test("anonymous payloads compare by field despite declaration order and different numeric refinements", t => {
  const source = `module Inline
version 1
event { Grade { value: Nat, unit: String } }
states v1 { Pending { unit: String, value: Int } terminal Accepted terminal Rejected }
machine Inline {
  init() => enter Pending { unit: "kg", value: 9 }
  state Pending(a) { on Grade(b) => { if a == b { enter Accepted } else { enter Rejected } } }
}`;
  const { plan } = example(t, source);
  const h = plan.handlers[1];
  assert.equal(h.shape["input.value"], "Nat");
  assert.equal(h.shape["saved.value"], "Int");
  exactly(plan, h, ["unit", "value"]);
});

test("a temporary can contain an invalid field until helper admission checks it", async t => {
  const local = archive.replace("if left == right", "let draft = right with { rows: right.rows + 801 } if draft == draft");
  const a = example(t, local), h = a.plan.handlers[1];
  assert.deepEqual(answers(a.plan, h, h.routes.map(r => r.when)), ["sat", "unsat"]);
  const old = (await compile(gamma, a.file)).bindings.archiveMachine;
  assert.equal(inspect(old, first, second), "Accepted");
  const checked = local.replace("external Scanner", "fn equal(a: Label, b: Label) -> Bool { a == b }\nexternal Scanner")
    .replace("if draft == draft", "if equal(draft, draft)");
  const b = example(t, checked);
  const check = b.plan.handlers[1].sites.find(s => s.label === "condition");
  assert.ok(check.safe);
  assert.deepEqual(answers(b.plan, b.plan.handlers[1], [check.safe, "(not " + check.safe + ")"]), ["unsat", "sat"]);
  const revised = (await compile(gamma, b.file)).bindings.archiveMachine;
  assert.throws(() => inspect(revised, first, second), { name: "RefinementError" });
});

test("different first fields do not erase a trap while constructing a later member", async t => {
  const source = archive.replace("left == right", "left == (right with { rows: right.rows / (left.rows - left.rows) })");
  const { file, plan } = example(t, source), h = plan.handlers[1];
  const check = h.sites.find(s => s.label === "condition");
  assert.ok(check.safe);
  const different = "(distinct " + h.vars["input.collection_id"] + " " + h.vars["saved.collection_id"] + ")";
  assert.deepEqual(answers(plan, h, [different, "(and " + different + " " + check.safe + ")"]), ["sat", "unsat"]);
  const { bindings } = await compile(gamma, file);
  assert.throws(() => inspect(bindings.archiveMachine, first, second), { name: "ArithmeticError" });
});
