// After npm run build:compiler, use Node 24 with Z3 on PATH.
// From the repo root run node 04-bench/automatic/refine-call-matrix.mjs
// From this directory run node refine-call-matrix.mjs
// Compare both proof directions with complete evaluation of each tiny
// program's domain using the public generated client and SQLite.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const variants = ["identity", "division", "validated"];
const stats = { pairs: 0, inputPairs: 0, proved: 0, changed: 0, inconclusive: 0 };

function helper(name, mode) {
  const item = name === "load";
  const arg = item ? "p.size" : "p";
  const type = mode === "validated" ? "Positive" : "Int";
  return "fn " + name + "(p: " + (item ? "Item" : "Size") + ") -> " + type +
    " { " + (mode === "division" ? "12 / " : "") + arg + " }";
}

function source(left, right, op, min, local) {
  return [
    "module Bins", "version 1",
    "type Size = Nat where self >= " + min + " && self <= 2",
    "type Positive = Nat where self > 0",
    "type Item { size: Size }",
    helper("load", left), helper("capacity", right),
    "event { Assign(Item) }", "states v1 { Ready terminal Chosen terminal Reserve }",
    "machine Bins(bound: Size) {", "  init() => enter Ready", "  state Ready { on Assign(item) => {",
    local ? "    let score = capacity(bound)" : "",
    "    if load(item) " + op + " " + (local ? "score" : "capacity(bound)") +
      " { enter Chosen } else { enter Reserve }",
    "  } }", "}",
  ].join("\n");
}

async function result(createBins, size, bound) {
  const client = createBins({ db: ":memory:", bootId: "one", nowMs: () => 0, externals: {} });
  try {
    client.create("test", { bound });
    try { return client.assign("test", { size }).state.tag; }
    catch (error) {
      assert.ok(["ArithmeticError", "RefinementError"].includes(error.name));
      assert.equal(client.get("test").state.tag, "Ready");
      const { name, message, operator, typeName, predicate, value } = error;
      return { name, message, operator, typeName, predicate, value };
    }
  } finally { await client.close(); }
}

function verdict(files) {
  const r = spawnSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20000 });
  assert.ifError(r.error);
  const report = JSON.parse(r.stdout);
  assert.ok(["proved", "changed"].includes(report.status));
  assert.equal(r.status, report.status === "proved" ? 0 : 1);
  if (report.status === "changed") {
    assert.equal(report.change.rolledBack, true);
    assert.equal(report.change.input.init.bound, 0);
    assert.deepEqual(report.change.event.payload, { size: 0 });
    assert.notDeepEqual(report.change.before, report.change.after);
  }
  return report.status;
}

const dir = mkdtempSync(join(tmpdir(), "gamma-call-order-"));
try {
  execFileSync("z3", ["--version"]);
  const files = ["direct.gamma", "local.gamma"].map(name => join(dir, name));
  for (const left of variants) for (const right of variants) {
    for (const op of ["==", "<", ">="]) for (const min of [0, 1]) {
      const machines = await Promise.all(files.map(async (file, i) => {
        writeFileSync(file, source(left, right, op, min, i === 1));
        return (await compile(gamma, file)).bindings.createBins;
      }));
      const status = verdict(files);
      assert.equal(verdict(files.toReversed()), status);
      let changed = false;
      const domain = min ? [1, 2] : [-0, 0, 1, 2];
      for (const a of domain) for (const b of domain) {
        const [before, after] = await Promise.all(machines.map(m => result(m, a, b)));
        if (status === "proved") assert.deepEqual(before, after, [left, right, op, min, a, b].join(" "));
        if (!isDeepStrictEqual(before, after)) changed = true;
        // The live event and saved bound must agree before serialization,
        // including the value on a thrown exception.
        if (left === "validated" && right === left && Object.is(a, -0) && b === 0) {
          assert.equal(before.name, "RefinementError");
          assert.ok(Object.is(before.value, 0) && Object.is(after.value, 0));
          assert.deepEqual(before, after);
        }
        stats.inputPairs++;
      }
      const partial = min === 0 && left !== "identity" && right !== "identity";
      assert.equal(changed, partial && left !== right);
      // Identical division failures, or identical Positive failures
      // carrying the one canonical zero, preserve the first public error.
      assert.equal(status, partial && left !== right ? "changed" : "proved");
      stats[changed ? "changed" : status === "proved" ? "proved" : "inconclusive"]++;
      stats.pairs++;
    }
  }
  console.log(JSON.stringify(stats));
} finally { rmSync(dir, { recursive: true, force: true }); }
