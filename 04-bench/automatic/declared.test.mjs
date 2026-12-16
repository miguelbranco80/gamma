// Behavior can be preserved even as a requirement is removed or made false.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { declarationChanges, declared } from "../../compiler/bin/model/declared.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const intro = stripped("04-bench/exp2-payout/intro/payout.gamma");
const contract = items => intro + "\ncontract {\n" + items.join("\n") + "\n}\n";
const clauses = [
  "invariant only_once: always (sent(Bank.pay) <= 1)",
  "liveness finishing: always (in Paying ~> is_terminal)",
  "witness paid: in Paid",
  "fair Bank.pay::Posted",
  'assumes source: "2  values"',
];

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-declared-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, s) => writeFileSync(join(dir, name), s);
  const read = name => readFileSync(join(dir, name), "utf8");
  const run = (code, ...args) => {
    const p = spawnSync(gamma, [...args, "--json"], {
      cwd: dir, encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(p.error);
    assert.equal(p.status, code, p.stderr + p.stdout.slice(0, 500));
    return JSON.parse(p.stdout);
  };
  return { save, read, run, dir };
}

test("a true equivalence proof cannot hide a newly violated invariant", t => {
  const { save, read, run, dir } = setup(t);
  save("before.gamma", intro);
  save("after.gamma", contract(["invariant without_receipt: always (in Paid ==> in Paying)"]));
  const r = run(1, "review", "before.gamma", "after.gamma", "--out", "audit");
  const { current, currentContract: c, proof, previousContract } = r.evidence;
  assert.equal(r.status, "failed");
  assert.equal(proof.status, "proved");
  assert.equal(current.status, "analyzed");
  assert.equal(current.automatic.omittedContractItems, 1);
  assert.deepEqual(current.claims, []);
  assert.equal(previousContract, undefined);
  assert.equal(c.status, "counterexample");
  assert.equal(c.diagnostics[0].code, "E0807");
  assert.deepEqual(c.claims.map(x => [x.name, x.status]), [["Inv_without_receipt", "violated"]]);
  assert.deepEqual(c.trace.map(x => [x.event, x.state]), [["init", "Paying"], ["Bank.pay::Posted", "Paid"]]);
  assert.deepEqual(c, JSON.parse(read("audit/currentContract/report.json")));
  assert.match(read("audit/currentContract/Payout.cfg"), /INVARIANT Inv_without_receipt/);
  assert.doesNotMatch(read("audit/current/Payout.cfg"), /Inv_without_receipt/);
  assert.deepEqual(r.changes.map(x => x.kind), ["declaration-added"]);
  const shown = spawnSync(gamma, ["review", "before.gamma", "after.gamma"], { cwd: dir, encoding: "utf8" });
  assert.equal(shown.status, 1, shown.stderr);
  assert.match(shown.stdout, /^FAILED.*\n.*Inv_without_receipt.*\n.*Posted → Paid/);
  assert.match(shown.stdout, /Proved equal fresh decisions/);
});

test("formatting and clause order are immaterial and ordinary verify still discovers companions", t => {
  const { save, run } = setup(t);
  save("before.gamma", contract(clauses));
  save("after.gamma", contract(clauses.toReversed()).replace("(in Paying ~> is_terminal)",
    "((in Paying)  ~>\n  is_terminal)"));
  save("after.outcomes.json", "not valid JSON");
  const r = run(0, "review", "before.gamma", "after.gamma");
  assert.equal(r.status, "preserved");
  assert.deepEqual(r.changes, []);
  assert.equal(r.evidence.previousContract.status, "inventory");
  assert.equal(r.evidence.previousContract.distinctStates, null);
  const c = r.evidence.currentContract;
  assert.equal(c.status, "bounded");
  assert.equal(c.outcomes, null);
  assert.match(brief(r),/External policies and outcome files need separate checks/);
  assert.equal(c.items.length, 5);
  assert.equal(c.assumptions.length, 2);
  assert.deepEqual(c.claims.map(x => [x.name, x.status]), [["Live_finishing", "bounded"], ["Inv_only_once", "bounded"]]);
  assert.deepEqual(c.witnesses.map(w => [w.name, w.status]), [["Reach_paid", "reached"]]);
  const ordinary = run(1, "verify", "after.gamma");
  assert.equal(ordinary.controlStatus, "bounded");
  assert.equal(ordinary.outcomes.status, "invalid");
  assert.equal(ordinary.diagnostics[0].code, "E0816");
});

test("changed formula under the same name, lost witness and changed assumptions each survive a passing model", t => {
  const { save, run } = setup(t);
  save("before.gamma", contract(clauses));
  save("after.gamma", contract([clauses[0].replace("<= 1", "<= 2"), clauses[1],
    "witness review: in NeedsReview", 'assumes source: "2 values"', "fair Bank.pay::TimedOut"]));
  const r = run(1, "review", "before.gamma", "after.gamma");
  assert.equal(r.status, "review");
  assert.equal(r.evidence.proof.status, "proved");
  assert.equal(r.evidence.currentContract.status, "bounded");
  assert.equal(r.evidence.current.automatic.omittedContractItems, r.evidence.previous.automatic.omittedContractItems);
  assert.deepEqual(r.changes.map(x => [x.subject, x.kind]), [
    ["invariant only_once", "declaration-changed"],
    ["witness paid", "declaration-removed"],
    ["fair Bank.pay::Posted", "declaration-removed"],
    ["assumes source", "declaration-changed"],
    ["witness review", "declaration-added"],
    ["fair Bank.pay::TimedOut", "declaration-added"],
  ]);
  assert.ok(r.changes.every(x => x.basis === "declaration"));
  const first = r.changes[0];
  assert.equal(first.before.body, "sent(Bank.pay) <= 1");
  assert.equal(first.after.body, "sent(Bank.pay) <= 2");
  assert.deepEqual(first.lines, [first.after.line]);
});

test("requirements and assumptions cannot all disappear in a preserved rewrite", t => {
  const { save, run } = setup(t);
  save("before.gamma", contract(clauses));
  save("after.gamma", intro);
  const r = run(1, "review", "before.gamma", "after.gamma");
  assert.equal(r.status, "review");
  assert.equal(r.evidence.currentContract, undefined);
  assert.equal(r.evidence.proof.status, "proved");
  const removed = r.changes.filter(c => c.kind === "declaration-removed");
  assert.equal(removed.length, 5);
  assert.ok(removed.every(c => c.before && !c.after));
  assert.deepEqual(r.changes.filter(c => c.kind !== "declaration-removed").map(c => c.kind), ["owner-rules"]);
});

test("missing evidence, malformed claims and assumptions alone have distinct outcomes", t => {
  const { save, run } = setup(t);
  save("missing.gamma", contract(["witness both: in Paid && in Paying"]));
  const missing = run(2, "review", "missing.gamma");
  assert.equal(missing.status, "unverified");
  assert.equal(missing.evidence.currentContract.witnesses[0].status, "unreachable");
  assert.equal(missing.evidence.currentContract.diagnostics[0].code, "E0814");
  save("invalid.gamma", contract(["invariant typo: always (in Paid ==> in MissingState)"]));
  const invalid = run(1, "review", "invalid.gamma");
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.evidence.currentContract.status, "invalid");
  assert.equal(invalid.evidence.currentContract.diagnostics[0].code, "E0604");
  save("prose.gamma", contract([clauses[3], clauses[4]]));
  const prose = run(0, "review", "prose.gamma");
  assert.equal(prose.status, "analyzed");
  assert.equal(prose.evidence.currentContract.status, "no-claims");
  assert.equal(prose.evidence.currentContract.distinctStates, null);
});

test("keep duplicate assumptions and reject mismatched reports from a checker", () => {
  const a = { kind: "assumes", name: "source", body: "first", line: 1 };
  const b = { ...a, body: "second", line: 2 };
  const old = { items: [a, a, b] };
  assert.deepEqual(declarationChanges(old, { items: [b, a, a] }), []);
  assert.equal(declarationChanges(old, { items: [b, a] }).length, 1);
  const valid = {
    items: [{ kind: "invariant", name: "ok", body: "is_terminal", line: 4 }],
    claims: [{ name: "Inv_ok", status: "bounded" }], witnesses: [], assumptions: [], runtimeChecks: [],
    status: "bounded", outcomes: null, policy: null,
  };
  const read = variant => declared(() => ({ ...valid, ...variant }), "current", "main.gamma",
    { omittedContractItems: 1, omittedRuntimeRules: 0 });
  assert.deepEqual(read({}), valid);
  assert.throws(() => read({ items: [] }), /counts changed/);
  assert.throws(() => read({ claims: [] }), /Incomplete/);
  assert.throws(() => read({ claims: [{ name: "Inv_ok", status: "unverified" }] }), /Incomplete/);
  assert.throws(() => read({ status: "no-claims" }), /Missing/);
  assert.throws(() => read({ outcomes: {} }), /Unexpected/);
});
