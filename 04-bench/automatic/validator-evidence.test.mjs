import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { validatorEvidence } from "../../compiler/bin/model/validator-evidence.mjs";
import { RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const source = (body, base = "Int", prelude = "") => `module Box
version 1
@PRE
fn accepted(n: @BASE) -> Bool { @BODY }
type Score = @BASE where accepted(self)
event { Grade(Score) }
external Svc { send readonly read(timeout: Duration) -> Found(Score) | TimedOut }
states v1 { Waiting terminal Done }
machine Box uses Svc {
  init() => { send Svc.read(timeout: 1s) enter Waiting }
  state Waiting {
    defer Grade
    on Svc.read::{Found | TimedOut} => enter Done
  }
}`.replace("@PRE", prelude).replaceAll("@BASE", base).replace("@BODY", body);

const upgrade = s => s.replace("version 1", "version 2").replace("machine Box", `states v2 { Waiting terminal Done }
migrate v1 -> v2 { Waiting => Waiting Done => Done }
machine Box`);

function run(bin, args, status) {
  const p = spawnSync(bin, args, { encoding: "utf8", timeout: 60000 });
  assert.ifError(p.error);
  assert.equal(p.status, status, p.stderr + p.stdout);
  return p.stdout;
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-admission-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(t, text, imports = {}) {
  const dir = scratch(t);
  for (const [name, body] of Object.entries(imports)) writeFileSync(join(dir, name), body);
  const input = join(dir, "main.gamma");
  writeFileSync(input, text);
  return input;
}

function compare(files) {
  const compatibility = JSON.parse(run(gamma, ["compat", ...files, "--json"], 2));
  assert.equal(compatibility.status, "unverified");
  assert.ok(compatibility.diagnostics.length > 0 && compatibility.diagnostics.every(d => d.code === "E0417"));
  return { compatibility };
}

async function inspect(t, a, b, expected) {
  const pair = [file(t, a), file(t, upgrade(b))];
  const result = await validatorEvidence(gamma, pair, compare(pair));
  assert.equal(result.status, expected, JSON.stringify(result));
  return result.checks;
}

test("a division change is invisible in ordinary samples but reproducible at admission", async t => {
  const old = source("n / 3 < 24374 || n / 3 > 24374");
  const pair = [file(t, old), file(t, upgrade(old.replaceAll("24374", "24375")))];
  const dir = scratch(t), out = join(dir, "review");
  const report = JSON.parse(run(gamma, ["review", ...pair, "--json", "--out", out], 1));
  assert.equal(report.status, "changed");
  const history = report.evidence.validatorHistories;
  assert.equal(history.status, "changed", JSON.stringify(history));
  assert.deepEqual(history.witnesses.map(w => w.phase), ["deferred", "reply"]);
  const { validators, compatibility } = report.evidence;
  assert.equal(compatibility.status, "unverified");
  assert.equal(validators.status, "loss", JSON.stringify(validators));
  assert.equal(validators.checks.length, 1);
  assert.deepEqual(validators.roots.map(r => r.aliases), [["Score"], ["Score"]]);
  const [row] = validators.checks;
  assert.deepEqual(row.events, ["Grade", "Svc.read::Found"]);
  assert.ok([73125, 73126, 73127].includes(row.lost.value));
  assert.ok([73122, 73123, 73124].includes(row.added.value));
  const script = join(out, "validators", row.file);
  assert.equal(row.digest, hash(readFileSync(script)));
  assert.equal(run("z3", [script], 0).trim(), "sat\nsat\nsat");

  // Independent replay through the adapter-facing API and a real FIFO.
  const [a, b] = await Promise.all(pair.map(async name => (await compile(gamma, name)).bindings.boxMachine));
  const reply = { tag: "Found", value: row.lost.value };
  a.protocol.reply("Svc.read", reply);
  assert.throws(() => b.protocol.reply("Svc.read", reply), RefinementError);
  const dbPath = join(dir, "db.sqlite");
  const first = new SqliteGammaStore({ dbPath, bootId: "old" });
  first.createInstance(a, "id", {});
  assert.ok(first.dispatchEvent(a, "id", { kind: "Grade", payload: row.lost.value }).deferred);
  first.close();
  const reopened = new SqliteGammaStore({ dbPath, bootId: "next" });
  try {
    reopened.upgrade(a);
    assert.throws(() => reopened.upgrade(b), RefinementError);
    assert.equal(reopened.getState("id").schemaVer, 1);
  } finally { reopened.close(); }
});

test("separate equal acceptance, extension, and loss even when both versions are non-total", async t => {
  const [same] = await inspect(t, source("n > 1"), source("n >= 2"), "equal");
  assert.deepEqual(same.answers, { common: "sat", lost: "unsat", added: "unsat" });
  const [more] = await inspect(t, source("n > 0"), source("n >= 0"), "extended");
  assert.equal(more.added.value, 0);
  assert.equal(more.lost, undefined);
  const [negative] = await inspect(t, source("n / 3 >= 0"), source("n >= 0"), "loss");
  assert.ok([-2, -1].includes(negative.lost.value));
  const [flag] = await inspect(t, source("true", "Bool"), source("n", "Bool"), "loss");
  assert.equal(flag.lost.value, false);
  const [text] = await inspect(t, source('n != "A"', "String"), source('n != "A" && n != "B"', "String"), "loss");
  assert.equal(text.lost.value, "B");
  const [empty] = await inspect(t, source("n != n"), source("true"), "unverified");
  assert.match(empty.reason, /No value passed/);
  const [none] = await inspect(t, source("true"), source("n != n"), "loss");
  assert.equal(none.common, undefined);
});

test("short circuits, eager lets and intermediate overflow count in both directions", async t => {
  for (const [left, right, value] of [
    ["n == 0 || 6 / n >= 0", "6 / n >= 0 || n == 0", 0],
    ["true", "let unused = 3 / n true", 0],
    ["n == 9007199254740991 || n + 1 > n", "n + 1 > n || n == 9007199254740991", Number.MAX_SAFE_INTEGER],
  ]) {
    const [a] = await inspect(t, source(left), source(right), "loss");
    const [b] = await inspect(t, source(right), source(left), "extended");
    assert.equal(a.lost.value, value);
    assert.equal(b.added.value, value);
    assert.equal(a.lost.after.error, "ArithmeticError");
    assert.equal(b.added.before.error, "ArithmeticError");
  }
});

test("a validator on an imported helper input or result can deny an otherwise admitted value", async t => {
  for (const position of ["input", "result"]) {
    function release(min) {
      const main = source("n >= 0").replace(/fn accepted.*\ntype Score.*/, 'use "./scores.gamma"');
      return file(t, main, {
        "scores.gamma": `module Scores
version 1
use "./limits.gamma"
fn check(n: Int) -> Bool { true }
type Score = Int where Limits.apply(self) >= 0`,
        "limits.gamma": `module Limits
version 1
type Positive = Int where check(self)
fn check(n: Int) -> Bool { n >= @MIN }
fn apply(n: @IN) -> @OUT { n }`.replace("@MIN", min)
          .replace("@IN", position === "input" ? "Positive" : "Int")
          .replace("@OUT", position === "result" ? "Positive" : "Int"),
      });
    }
    const pair = [release(1), release(2)];
    for (const [files, status] of [[pair, "loss"], [pair.toReversed(), "extended"]]) {
      const r = await validatorEvidence(gamma, files, compare(files));
      assert.equal(r.status, status, JSON.stringify(r));
      assert.deepEqual(r.checks.map(v => v.name), ["Score"]);
      const [check] = r.checks;
      const sample = check.lost ?? check.added;
      assert.equal(sample.value, 1);
      assert.match(sample.before.message ?? sample.after.message, /Positive/);
    }
  }
});

test("a nested record with another unsupported change cannot pass on the first scalar alone", async t => {
  const record = (body, suffix) => source(body, "Int", `
type Stamp = String where good(self)
fn good(s: String) -> Bool { s + "!" != "@X" }`.replace("@X", suffix))
    .replace("Grade(Score)", "Grade { score: Score, other: Stamp }");
  const checks = await inspect(t, record("n > 1", "X"), record("n >= 2", "Y"), "unverified");
  assert.deepEqual(checks.map(c => [c.name, c.status]), [["Score", "equal"], ["Stamp", "unverified"]]);
  assert.match(checks[1].reason, /Unsupported scalar operation/);
  const pair = [file(t, source("n > 1")), file(t, source("n >= 2"))];
  const evidence = compare(pair);
  const stale = await validatorEvidence(gamma, pair, { ...evidence, previousInduction: { digest: "wrong" } });
  assert.equal(stale.status, "unverified");
  assert.match(stale.error, /Build changed/);
  evidence.compatibility.diagnostics.pop();
  const missing = await validatorEvidence(gamma, pair, evidence);
  assert.equal(missing.status, "unverified");
  assert.match(missing.error, /sites changed/);
  writeFileSync(pair[1], source("n >= 2").replace("Grade(Score)", "Grade(Int)"));
  assert.equal(JSON.parse(run(gamma, ["compat", ...pair, "--json"], 1)).status, "incompatible");
  assert.equal((await validatorEvidence(gamma, pair, evidence)).status, "unverified");
});

test("a purported loss that fails runtime replay cannot become evidence", async t => {
  const pair = [file(t, source("n > 1")), file(t, source("n >= 2"))];
  const dir = scratch(t), path = process.env.PATH;
  writeFileSync(join(dir, "z3"), `#!/usr/bin/env node
const text = require("node:fs").readFileSync(0, "utf8");
console.log(process.argv.includes("--version") ? "test" :
  text.includes("get-value") ? "sat\\n((x0 2))" : "sat\\nsat\\nunsat");
`, { mode: 0o755 });
  try {
    process.env.PATH = dir + delimiter + path;
    const result = await validatorEvidence(gamma, pair, compare(pair));
    assert.equal(result.status, "disagreement", JSON.stringify(result));
    assert.equal(result.checks[0].lost, undefined);
  } finally { process.env.PATH = path; }
});
