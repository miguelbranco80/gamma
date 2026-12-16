import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { hash } from "../../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const rooms = resolve(import.meta.dirname, "../../exp6-first-use/rooms/main.gamma");
const print = resolve(import.meta.dirname, "../../exp6-first-use/print/main.gamma");
const read = path => readFileSync(path, "utf8");
const grade = `module Grade
version 1
type Nonzero = Int where self != 0
fn admitted(i: Int) -> Bool { i != 0 }
external Marks { send readonly read(paper_id: Int, timeout: Duration) -> Found(Int) | TimedOut }
states v1 { Checking terminal Done }
machine Grade(paper_id: Nonzero) uses Marks {
  init() => { send Marks.read(paper_id, timeout: 2s) enter Checking }
  state Checking {
    on Marks.read::Found(score) => enter Done
    on Marks.read::TimedOut => enter Done
  }
}
contract {
  enforce same_paper on Marks.read(id) => admitted(id) && id == paper_id
  enforce strict on Marks.read::Found(id, value) => value != id
}`;

function file(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "source.gamma");
  writeFileSync(path, source);
  return path;
}
async function compare(paths, expected, options) {
  const report = await guardEvidence(gamma, paths, options);
  assert.equal(report.status, expected, JSON.stringify(report));
  return report;
}

test("generated guards, wire names and helper bodies determine admission", async t => {
  const base = file(t, grade), out = mkdtempSync(join(tmpdir(), "gamma-guard-queries-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const equal = file(t, grade.replace("admitted(id) && id == paper_id", "paper_id == id")
    .replace("id, value) => value != id", "sent, mark) => !(sent == mark)"));
  const report = await compare([base, equal], "equal", { out });
  assert.deepEqual(report.checks.map(c => c.reply), [null, "Found"]);
  for (const c of report.checks) {
    assert.deepEqual(c.answers, { common: "sat", lost: "unsat", added: "unsat" });
    assert.equal(hash(read(join(out, "guards", c.file))), c.digest);
    assert.equal(c.common.request.paperId, c.common.context.paperId);
  }
  const changed = file(t, grade.replace("i != 0", "i / 3 != 24375"));
  const { checks } = await compare([base, changed], "loss");
  assert.ok([73125, 73126, 73127].includes(checks[0].lost.context.paperId));
  assert.equal(checks[1].status, "equal", "the request loss is independent of reply validation");
  assert.equal((await compare([changed, base], "extended")).checks[0].added.before.error, "ContractError");
  assert.match((await compare([base, changed], "unverified", { digests: report.digests })).error, /Build changed/);
});

test("eager overflow rejects one request, short-circuiting and empty baselines stay distinct", async t => {
  const base = file(t, grade);
  const max = Number.MAX_SAFE_INTEGER;
  const edit = replacement => file(t, grade.replace("i != 0", replacement));
  const trap = edit("i + 1 != 1");
  const { lost } = (await compare([base, trap], "loss")).checks[0];
  assert.equal(lost.context.paperId, max);
  assert.equal(lost.after.error, "ArithmeticError");
  await compare([base, edit("i == " + max + " || i + 1 != 1")], "equal");
  const empty = edit("false");
  const report = await compare([empty, empty], "unverified");
  assert.ok(report.checks.every(c => c.reason?.includes("No accepted baseline")));
});

test("changed answer binding and a named record distinguish different wire slots", async t => {
  const revised = file(t, read(print).replace("contract {",
    'contract {\n  enforce retained on Spool.inspect::Found(sent, job) => job.key != sent || job.content != "old"'));
  const check = (await compare([print, revised], "loss")).checks.find(c => c.reply === "Found");
  assert.deepEqual(check.lost.result, { tag: "Found", value: { key: check.lost.context.operation, content: "old" } });
  assert.equal(check.lost.after.error, "ContractError");
  const lost = (await compare([rooms, file(t, read(rooms).replace("time == slot && who == customer",
    "time == customer && who == slot"))], "loss")).checks.find(c => c.operation === "Calendar.claim");
  assert.ok(lost.added && lost.lost);
  assert.notEqual(lost.lost.context.customer, lost.lost.context.slot);
  assert.equal(lost.lost.context.customer, lost.lost.request.customer);
});

test("no remote rules, unsupported predicates and incompatible protocols yield no positive evidence", async t => {
  const plain = file(t, grade.split("contract {")[0]);
  assert.match((await compare([plain, plain], "unverified")).error, /No retained/);
  const unsupported = file(t, read(rooms).replace("place == room", 'place == room + ""'));
  const report = await compare([rooms, unsupported], "unverified");
  assert.equal(report.checks[0].status, "unverified");
  const changed = file(t, read(rooms).replaceAll("Known", "Exists"));
  assert.match((await compare([rooms, changed], "unverified")).error, /structural compatibility/);
});
