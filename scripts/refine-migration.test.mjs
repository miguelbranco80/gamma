// The fresh program, a declared schema and a copied payload are three
// different checks. Test the last one against real generated functions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compile } from "../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../runtime/src/index.ts";

const root = resolve(import.meta.dirname, "..");
const gamma = join(root, "compiler/target/release/gamma");
const payments = join(root, "04-bench/exp4-payments");
const old = join(payments, "payout.gamma");
const live = join(payments, "payout-v2.gamma");
const fresh = "freshDecisionEquivalence", saved = "savedPayloadPreservation";
const required = "--require-migration", bare = "--decisions-only";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-saved-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(t, source) {
  const name = join(scratch(t), "app.gamma");
  writeFileSync(name, source);
  return name;
}

function inspect(code, ...args) {
  const p = spawnSync(gamma, [...args, "--json"], { cwd: root, encoding: "utf8",
    timeout: args[0] === "review" ? 90000 : 10000, maxBuffer: 16 * 1024 * 1024 });
  assert.ifError(p.error);
  assert.equal(p.status, code, p.stdout + p.stderr);
  return JSON.parse(p.stdout);
}

function change(t, from, to) {
  const source = readFileSync(live, "utf8");
  const edited = source.replace(from, to);
  assert.notEqual(edited, source);
  const dir = scratch(t);
  copyFileSync(join(payments, "protocol.gamma"), join(dir, "protocol.gamma"));
  const path = join(dir, "app.gamma");
  writeFileSync(path, edited);
  return path;
}

const schema = `{
  New
  Saved { owner_id: String, receipt_id: String }
  Packed(Entry)
  terminal Complete(String)
  terminal Refused(String)
}`;
const moves = `states v2 ` + schema + `
migrate v1 -> v2 {
  New => New
  Saved(s) => Saved { receipt_id: s.receipt_id, owner_id: s.owner_id }
  Packed(s) => Packed(Entry { owner_id: s.owner_id, receipt_id: s.receipt_id })
  Complete(r) => Complete(r)
  Refused(r) => Refused(r)
}`;
const v1 = `module Filing
version 1
type Id = String
type Entry { owner_id: String, receipt_id: String }
event { Advance }
states v1 ` + schema + `
machine Filing(owner_id: String, receipt_id: String) {
  init() => { enter New }
  state New {
    on Advance => enter Saved { owner_id: owner_id, receipt_id: receipt_id }
  }
  state Saved(s) {
    on Advance => enter Packed(Entry { owner_id: s.owner_id, receipt_id: s.receipt_id })
  }
  state Packed(s) {
    on Advance => enter Complete(s.owner_id)
  }
}
view v1 -> String {
  New => ""
  Saved(s) => s.owner_id
  Packed(s) => s.owner_id
  Complete(r) => r
  Refused(r) => r
}`;
const v2 = v1.replace("version 1", "version 2").replace("machine Filing", moves + "\nmachine Filing");

test("all tags preserve typed values by identity or direct projection, including named records", async t => {
  const previous = file(t, v1);
  const direct = v2.replace(/Saved\(s\) => Saved .+/, "Saved(s) => Saved(s)")
    .replace(/Packed\(s\) => Packed.+/, "Packed(s) => Packed(s)");
  assert.notEqual(direct, v2);
  const ctx = { ownerId: "A", receiptId: "B" };
  for (const candidate of [file(t, direct), file(t, v2)]) {
    const r = inspect(0, "refine", previous, candidate, required);
    assert.deepEqual(r.proven, [fresh, saved]);
    assert.equal(r.migration.status, "proved");
    assert.deepEqual(r.migration.tags, ["New", "Saved", "Packed", "Complete", "Refused"]);
    const { bindings: { filingMachine: machine } } = await compile(gamma, candidate);
    for (const tag of r.migration.tags) {
      const state = tag === "New" ? { tag } : { tag, value: ["Saved", "Packed"].includes(tag) ? ctx : "C" };
      machine.protocol.state(1, state);
      const result = machine.migrate(1, state, ctx);
      machine.protocol.state(2, result);
      assert.deepEqual(result, state);
    }
  }
});

test("all four same-typed source maps agree with the generated function, even when sample values coincide", async t => {
  const previous = file(t, v1);
  for (const first of ["owner_id", "receipt_id"]) for (const second of ["owner_id", "receipt_id"]) {
    const after = file(t, v2.replace("receipt_id: s.receipt_id, owner_id: s.owner_id",
      "receipt_id: s." + second + ", owner_id: s." + first));
    assert.equal(inspect(0, "compat", previous, after).status, "compatible");
    const { bindings: { filingMachine: machine } } = await compile(gamma, after);
    let unchanged = true;
    for (const ownerId of ["A", "B"]) for (const receiptId of ["A", "B"]) {
      const value = { ownerId, receiptId };
      const before = { tag: "Saved", value };
      const result = machine.migrate(1, before, value);
      if (ownerId === receiptId) assert.deepEqual(result, before);
      unchanged &&= isDeepStrictEqual(result, before);
    }
    const ordinary = inspect(0, "refine", previous, after);
    assert.deepEqual(ordinary.proven, [fresh]);
    assert.equal(ordinary.migration.status, unchanged ? "proved" : "unverified");
    const gate = inspect(unchanged ? 0 : 2, "refine", previous, after, required);
    assert.equal(gate.status, unchanged ? "proved" : "unverified");
    assert.deepEqual(gate.proven, unchanged ? [fresh, saved] : [fresh]);
    if (!unchanged) assert.match(gate.migration.reason, /Saved.*must copy/);
  }
});

test("changed tags, context reads, named record substitutions, literals and migration helpers fail closed", t => {
  const previous = file(t, v1);
  for (const candidate of [
    v2.replace("Complete(r) => Complete(r)", "Complete(r) => Refused(r)"),
    v2.replace("owner_id: s.owner_id", "owner_id: owner_id"),
    v2.replace("Packed(Entry { owner_id: s.owner_id", "Packed(Entry { owner_id: s.receipt_id"),
    v2.replace("Complete(r) => Complete(r)", 'Complete(r) => Complete("same")'),
    ...["x", '"other"'].map(body => v2.replace("states v1", "fn remap(x: String) -> String { " + body + " }\nstates v1")
      .replace("owner_id: s.owner_id", "owner_id: remap(s.owner_id)")),
  ]) {
    const result = inspect(2, "refine", previous, file(t, candidate), required);
    assert.deepEqual(result.proven, [fresh]);
    assert.equal(result.migration.status, "unverified");
    assert.deepEqual(result.migration.tags, []);
  }
});

test("require exact released types and a unique, adjacent incoming migration", t => {
  const previous = file(t, v1);
  for (const [candidate, reason] of [
    [v1, /adjacent/],
    [v2.replace("states v1", "states v0 { Legacy }\nmigrate v0 -> v2 { Legacy => New }\nstates v1"), /Ambiguous/],
    [v2.replace("Saved { owner_id: String", "Saved { owner_id: Id"), /Saved differs/],
    [v2.replace("terminal Refused(String)", "terminal Refused(String) terminal Missing")
      .replace("New => New", "Missing => New New => New"), /coverage differs/],
  ]) {
    const next = file(t, candidate);
    const report = inspect(2, "refine", previous, next, required);
    assert.equal(report.migration.status, "unverified");
    assert.match(report.migration.reason, reason);
    assert.deepEqual(report.proven, [fresh]);
  }
  const backward = inspect(2, "refine", file(t, v2), previous, required);
  assert.match(backward.migration.reason, /adjacent/);
});

test("task slot renaming preserves values independently of added enforcement or changed views", t => {
  const guarded = inspect(2, "refine", old, live, required);
  assert.equal(guarded.migration.status, "proved");
  assert.match(guarded.error, /enforcement/);
  const report = inspect(0, "refine", old, live, required, bare);
  assert.deepEqual(report.migration.tags, ["Authorizing", "Posting", "Looking", "Recording", "Returned"]);
  assert.deepEqual(report.renamed, [{ before: "permit", after: "authorization" }]);
  assert.deepEqual(report.proven, [fresh, saved]);
  for (const bad of [
    change(t, "Some(s.posting)", "Some(s.authorization)"),
    change(t, "key operation", "key payee"),
  ]) {
    const result = inspect(2, "refine", old, bad, required, bare);
    assert.equal(result.status, "unverified");
    assert.deepEqual(result.proven, []);
  }
});

test("SQLite accepts a swapped task frame despite fresh equivalence and structural compatibility", async t => {
  const bad = change(t, "authorization: s.permit, posting: s.posting", "authorization: s.posting, posting: s.permit");
  assert.equal(inspect(0, "compat", old, bad).status, "compatible");
  const result = inspect(2, "refine", old, bad, bare, required);
  assert.deepEqual(result.proven, [fresh]);
  assert.match(result.migration.reason, /Recording.*authorization must copy s.permit/);

  // A second v2 build can still see tickets that have never been upgraded.
  const sameVersion = inspect(2, "review", live, bad);
  assert.equal(sameVersion.status, "unverified", sameVersion.error);
  assert.equal(sameVersion.evidence.proof.status, "proved");
  assert.equal(sameVersion.evidence.proof.incomingMigration.status, "unverified");
  assert.match(sameVersion.blocked, /existing migration into v2.*Recording.*authorization must copy s.permit/);

  const { bindings: initial } = await compile(gamma, old);
  const { bindings: { writerMachine } } = await compile(gamma, join(payments, "writer.gamma"));
  for (const candidate of [live, bad]) {
    const { bindings: next } = await compile(gamma, candidate);
    const dbPath = join(scratch(t), "db.sqlite");
    const db = new SqliteGammaStore({ dbPath, bootId: "one" });
    db.linkWriter(initial.payoutMachine, writerMachine, assert.fail);
    const client = initial.createPayout({ db, externals: {
      Approvals: { check: () => ({ tag: "Granted", value: "permit" }) },
      Bank: { post: () => ({ tag: "Posted", value: "posting" }) },
    } });
    const view = mod => mod.payoutViews.v2;
    try {
      client.create("id", { operation: "id", payee: "Ann", currency: "CHF", gross: 10001 });
      await client.runner.pump("id");
      await client.runner.pump("id");
      assert.equal(view(initial)(client.get("id").state).receipt.value, "posting");
    } finally { await client.close(); db.close(); }
    const reopened = new SqliteGammaStore({ dbPath, bootId: "two" });
    try {
      reopened.linkWriter(next.payoutMachine, writerMachine, assert.fail);
      reopened.upgrade(next.payoutMachine);
      const state = reopened.getState("id").state;
      assert.equal(state.tag, "Recording");
      const expected = candidate === bad ? "permit" : "posting";
      assert.equal(state.value.posting, expected);
      assert.equal(view(next)(state).receipt.value, expected);
    } finally { reopened.close(); }
  }
});

test("whole-frame forwarding cannot implement a swap of private names at different positions", async t => {
  const first = `module Pair
version 1
external Api { send readonly read(timeout: Duration) -> Ready(String) | TimedOut }
task Pair(id: String) -> String key id uses Api {
  let left: String = await Api.read(timeout: 1s) as First { Ready(x) => resume x TimedOut => retry }
  let right: String = await Api.read(timeout: 1s) as Second { Ready(x) => resume x TimedOut => retry }
  let extra: String = await Api.read(timeout: 1s) as Third { Ready(x) => resume x TimedOut => retry }
  return left + right + extra
}
view v1 -> String { First | Second => "" Third(s) => s.left Returned(x) => x }`;
  const second = first.replaceAll("left", "temp").replaceAll("right", "left").replaceAll("temp", "right")
    .replace("version 1", "version 2").replace("task Pair", `states v1 {
  First Second { left: String } Third { left: String, right: String } terminal Returned(String)
}
migrate v1 -> v2 {
  First => First
  Second(s) => Second { right: s.left }
  Third(s) => Third { right: s.left, left: s.right }
  Returned(x) => Returned(x)
}
task Pair`);
  const previous = file(t, first);
  const correct = file(t, second);
  const wrong = file(t, second.replace("Third { right: s.left, left: s.right }", "Third(s)"));
  assert.deepEqual(inspect(0, "refine", previous, correct, required).proven, [fresh, saved]);
  const failed = inspect(2, "refine", previous, wrong, required);
  assert.deepEqual(failed.proven, [fresh]);
  assert.match(failed.migration.reason, /Third.*copy each slot/);
  const before = { tag: "Third", value: { left: "A", right: "B" } };
  for (const f of [correct, wrong]) {
    const { bindings: { pairMachine, pairViews } } = await compile(gamma, f);
    const after = pairMachine.migrate(1, before, { id: "ticket" });
    assert.equal(after.value.right, f === correct ? "A" : "B");
    assert.equal(pairViews.v1(after), f === correct ? "A" : "B");
  }
});

test("review keeps current handlers separate from a change to the historical schema", async t => {
  const original = file(t, v2);
  const refactor = v2.replace("Saved(s) => Saved { receipt_id: s.receipt_id, owner_id: s.owner_id }", "Saved(s) => Saved(s)");
  for (const [source, expected] of [["\n\n" + v2, "matchingCode"], [refactor, "directCopies"]]) {
    const r = inspect(0, "review", original, file(t, source));
    assert.equal(r.status, "preserved", r.error);
    assert.deepEqual(r.evidence.proof.incomingMigration, { status: "matched", basis: expected });
  }
  const altered = file(t, v2.replace("Saved { owner_id: String,", "Saved { extra: String, owner_id: String,"));
  const stopped = inspect(2, "review", original, altered);
  assert.equal(stopped.evidence.proof.status, "proved");
  assert.match(stopped.blocked, /Stored schema v1.Saved changed/);

  const { bindings: before } = await compile(gamma, file(t, v1));
  const { bindings: after } = await compile(gamma, altered);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one" });
  try {
    db.createInstance(before.filingMachine, "a", { ownerId: "A", receiptId: "R" });
    db.dispatchEvent(before.filingMachine, "a", { kind: "Advance" });
    assert.throws(() => db.upgrade(after.filingMachine), /Saved.extra/);
    assert.equal(db.getState("a").schemaVer, 1);
  } finally { db.close(); }
});

test("changing a helper used only by the migration cannot pass on matched fresh decisions", t => {
  const source = v2.replace("states v1", "fn copy(saved: String) -> String { saved }\nstates v1")
    .replace("receipt_id: s.receipt_id, owner_id", "receipt_id: copy(s.receipt_id), owner_id");
  const before = file(t, source);
  const identical = inspect(0, "review", before, file(t, "\n" + source));
  assert.equal(identical.evidence.proof.incomingMigration.basis, "matchingCode");
  const edited = file(t, source.replace("String { saved }", 'String { "invented" }'));
  const r = inspect(2, "review", before, edited);
  assert.equal(r.status, "unverified", r.error);
  assert.notEqual(r.evidence.proof.incomingMigration?.status, "matched");
});

test("removing support for an older format is visible even after an unchanged fresh start", t => {
  const prior = file(t, v2);
  const gone = v2.replace("states v1 " + schema, "").replace(/migrate v1 -> v2 \{[^]*?\n\}/, "");
  const report = inspect(1, "review", prior, file(t, gone));
  assert.equal(report.status, "invalid");
  assert.ok(report.evidence.compatibility.diagnostics.some(d => d.code === "E0401"));
});
