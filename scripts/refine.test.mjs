// Proof boundaries and independent concrete checks for gamma refine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compile, hash } from "../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../runtime/src/index.ts";

const root = resolve(import.meta.dirname, "..");
const gamma = join(root, "compiler/target/release/gamma");
const intro = "04-bench/exp2-payout/intro/payout.gamma";
const old = "04-bench/exp4-payments/payout.gamma";
const live = "04-bench/exp4-payments/payout-v2.gamma";
const z3 = spawnSync("z3", ["--version"]).status === 0;
const solver = { skip: z3 ? false : "Z3 is required for the scalar proof controls" };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma refine "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function mutate(t, file, from, to) {
  const base = resolve(root, file);
  const dir = scratch(t);
  for (const name of ["approval.gamma", "protocol.gamma"]) {
    const sibling = join(dirname(base), name);
    if (existsSync(sibling)) copyFileSync(sibling, join(dir, name));
  }
  const source = readFileSync(base, "utf8");
  const changed = source.replace(from, to);
  assert.notEqual(changed, source);
  const next = join(dir, "candidate.gamma");
  writeFileSync(next, changed);
  return next;
}

function run(status, before, after, { env, args = [] } = {}) {
  const result = spawnSync(gamma, ["refine", before, after, "--json", ...args], {
    cwd: root, encoding: "utf8", timeout: 20000, env,
  });
  assert.ifError(result.error);
  assert.equal(result.status, { proved: 0, changed: 1, unverified: 2 }[status], result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, status);
  assert.deepEqual(report.proven, status === "proved" ? ["freshDecisionEquivalence"] : []);
  return report;
}

function isolated(t) {
  const dir = scratch(t);
  symlinkSync(process.execPath, join(dir, "node"));
  return { ...process.env, PATH: dir };
}

test("a real saved-task rename has an exact fresh-start proof in either direction without a solver", t => {
  const env = isolated(t);
  const bare = { env, args: ["--decisions-only"] };
  const added = run("unverified", old, live, { env });
  assert.match(added.error, /enforcement rules/);
  assert.equal(added.enforcement, "included");
  assert.deepEqual([added.before.enforcements, added.after.enforcements], [0, 5]);
  const forward = run("proved", old, live, bare);
  assert.deepEqual(forward.renamed, [{ before: "permit", after: "authorization" }]);
  assert.equal(forward.enforcement, "excluded");
  assert.equal(forward.before.ignoredEnforcements, 0);
  assert.equal(forward.after.ignoredEnforcements, 5);
  assert.deepEqual(forward.obligations, []);
  const human = spawnSync(gamma, ["refine", old, live, ...bare.args], { cwd: root, encoding: "utf8", env });
  assert.equal(human.status, 0);
  assert.match(human.stdout, /Excluded enforcement rules \(0 before, 5 after\)/);
  assert.equal(run("proved", live, old, bare).commonDigest, forward.commonDigest);
  // Keep the rename but give both releases the same five guards.
  const rules = readFileSync(resolve(root, live), "utf8").match(/  enforce approved_order[\s\S]*?(?=  assumes authority)/)[0];
  const guardedOld = mutate(t, old, "  assumes authority", rules + "  assumes authority");
  const guarded = run("proved", guardedOld, live, { env });
  assert.equal(guarded.after.ignoredEnforcements, 0);
  assert.notEqual(guarded.commonDigest, forward.commonDigest);
  assert.equal(run("proved", live, guardedOld, { env }).commonDigest, guarded.commonDigest);
  const privateChange = mutate(t, live, "Some(s.posting)", "Some(s.authorization)");
  run("unverified", old, privateChange, bare);
  run("unverified", guardedOld, privateChange, { env });
});

test("same-typed substitutions in a public request cannot be renamed away", t => {
  const swapped = mutate(t, live, "gross), authorization, timeout", "gross), payee, timeout");
  run("unverified", old, swapped, { args: ["--decisions-only"] });
  run("unverified", live, swapped);
  run("unverified", live, mutate(t, live, "key operation", "key payee"));
  run("unverified", intro, mutate(t, intro, /Posted/g, "Settled"));
  run("unverified", intro, mutate(t, intro, "states v1", "invalid"));
  run("unverified", intro, mutate(t, intro, "enter Paying", "send Bank.pay(id, cents, timeout: 5s) enter Paying"));
});

test("opposite executable predicates with identical counts prevent an equivalence claim", async t => {
  const rule = mutate(t, live, "sent == payment", "sent != payment");
  const rejected = run("unverified", live, rule);
  assert.match(rejected.error, /enforcement rules/);
  assert.deepEqual([rejected.before.enforcements, rejected.after.enforcements], [5, 5]);
  const report = run("proved", live, rule, { args: ["--decisions-only"] });
  assert.equal(report.after.ignoredEnforcements, 5);
  assert.match(report.limits[0], /Owner rules/);
  const init = { operation: "order", payee: "seller", currency: "CHF", gross: 12345 };
  for (const file of [live, rule]) {
    const { bindings: { payoutMachine: m } } = await compile(gamma, file);
    const ctx = m.extractContext(init);
    const step = m.init(init, () => 1, 0, ctx);
    const check = () => m.protocol.decision(m.version, step, ctx);
    if (file === rule) assert.throws(check, /approved_order/);
    else assert.doesNotThrow(check);
  }
});

test("a guard can reject a scalar model before it becomes an observable command", solver, t => {
  const base = mutate(t, intro, /}\s*$/, "}\ncontract { enforce own on Bank.pay(sent, amount) => sent == id }\n");
  const next = mutate(t, base, "send Bank.pay(id, cents,",
    'let target = if cents == 12345 { "other" } else { id } send Bank.pay(target, cents,');
  const stopped = run("unverified", base, next);
  assert.match(stopped.error, /ContractError/);
  assert.equal(stopped.change, undefined);
  assert.equal(run("changed", base, next, { args: ["--decisions-only"] }).change.input.init.cents, 12345);
});

test("a pure view edit, timer delay, deferred arrival or same-tag reentry blocks equivalence", t => {
  const differs = (before, after) => assert.match(run("unverified", before, after).error, /decision code or public protocol/);
  const view = mutate(t, live, 'status: "Pending"', 'status: "Waiting"');
  differs(live, view);
  const timer = mutate(t, intro, "state Paying {", "state Paying after 1h => Alarm { on Alarm => enter NeedsReview");
  differs(timer, mutate(t, timer, "after 1h", "after 2h"));
  const event = mutate(t, intro, "states v1", "event { Ping }\nstates v1");
  const queue = mutate(t, event, /state (Paying|Checking) {/g, "state $1 { ignore Ping");
  differs(queue, mutate(t, queue, "ignore Ping", "defer Ping"));
  const stay = mutate(t, queue, "ignore Ping", "on Ping => stay Paying");
  differs(stay, mutate(t, stay, "stay Paying", "enter Paying"));
});

test("a changed timeout is visible even when the request payload is unchanged", solver, t => {
  const { change } = run("changed", intro, mutate(t, intro, "timeout: 5s", "timeout: 6s"));
  assert.deepEqual([change.path, change.before, change.after], ["pending[0].timeoutMs", 5000, 6000]);
});

test("a Z3-dependent equivalence is unverified if the solver is absent or reports unknown", t => {
  const next = mutate(t, live, "gross / 100", "(gross / 10) / 10");
  const env = isolated(t);
  const missing = run("unverified", live, next, { env });
  assert.match(missing.error, /z3/);
  writeFileSync(join(env.PATH, "z3"), "#!/bin/sh\nprintf 'sat\\nunknown\\n'\n", { mode: 0o755 });
  assert.equal(run("unverified", live, next, { env }).obligations[0].status, "unknown");
});

test("a nested scalar helper preserves every fee in the admitted range", solver, t => {
  const next = mutate(t, live, "fn fee(gross: Cents) -> Int { gross / 100 }",
    "fn tenth(y: Int) -> Int { y / 10 }\nfn fee(gross: Cents) -> Int { tenth(tenth(gross)) }");
  const dir = process.env.GAMMA_REFINE_EVIDENCE ?? join(scratch(t), "proof");
  const result = run("proved", live, next, { args: ["--out", dir] });
  run("proved", old, next, { args: ["--decisions-only"] });
  assert.equal(result.obligations.length, 1);
  const [claim] = result.obligations;
  assert.equal(claim.label, "fee");
  assert.equal(claim.status, "proved");
  const input = readFileSync(join(dir, claim.file), "utf8");
  assert.equal(hash(input), claim.digest);
  assert.equal(spawnSync("z3", ["-in", "-smt2"], { input, encoding: "utf8" }).stdout.trim(), "sat\nunsat");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")), result);
  run("unverified", live, next, { args: ["--out", dir] });
});

test("a shared fee helper can change an order even with all original enforcements", solver, t => {
  const next = mutate(t, live, "gross / 100", "gross / 50");
  const { change } = run("changed", live, next);
  assert.equal(change.path, "pending[0].payload.order.fee");
  const amount = change.input.init.gross;
  assert.equal(change.before, Math.trunc(amount / 100));
  assert.equal(change.after, Math.trunc(amount / 50));
  assert.notEqual(change.before, change.after);
});

test("an identity helper named like the attempt allocator preserves the actual queued amount", solver, async t => {
  const alias = mutate(t, intro, "states v1", "fn alloc_attempt_id(x: Cents) -> Cents { x }\nstates v1");
  const next = mutate(t, alias, "Bank.pay(id, cents,", "Bank.pay(id, alloc_attempt_id(cents),");
  const result = run("proved", intro, next);
  assert.equal(result.obligations[0].label, "init");
  assert.match(result.limits.at(-1), /trust Z3/);
  // The formula describes a pure call. A captured JS parameter used to
  // allocate a second attempt instead, queuing 2 cents for this order.
  const { bindings: { payoutMachine } } = await compile(gamma, next);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  try {
    db.createInstance(payoutMachine, "one", { id: "order-1", cents: 12345 });
    const [request] = db.claimPendingOutbox("one", 0, payoutMachine.protocol.command);
    assert.deepEqual(request.payload, { id: "order-1", cents: 12345 });
    assert.equal(db.db.prepare("SELECT next_attempt_id FROM envelopes").get().next_attempt_id, 2);
  } finally { db.db.close(); }
  const different = mutate(t, next, "Cents { x }", "Cents { if x == 12345 { 2 } else { x } }");
  const { change } = run("changed", intro, different);
  assert.deepEqual([change.input.init.cents, change.before, change.after], [12345, 12345, 2]);
});

test("the arithmetic branch missed by all named handlers yields a real outbox witness", solver, async t => {
  const next = mutate(t, intro, "send Bank.pay(id, cents, timeout: 5s)",
    'let account = if cents * 2 == 24690 { "another" } else { id }\n    send Bank.pay(account, cents, timeout: 5s)');
  const { change, obligations } = run("changed", intro, next);
  assert.equal(obligations[0].bothDefined, true);
  assert.equal(change.input.init.cents, 12345);
  assert.equal(change.after, "another");
  assert.equal(change.replayed, true);
  // Exercise ordinary generated clients and the real in-memory SQLite store.
  for (const [file, id] of [[intro, change.before], [next, change.after]]) {
    const { bindings: { payoutMachine } } = await compile(gamma, resolve(root, file));
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => change.input.atMs });
    try {
      db.createInstance(payoutMachine, "one", change.input.init);
      const [request] = db.claimPendingOutbox("one", change.input.atMs, payoutMachine.protocol.command);
      assert.equal(request.payload.id, id);
    } finally { db.db.close(); }
  }
});

test("eager arguments, discarded overflowing lets and division traps block a proof", solver, t => {
  for (const change of [
    "let unused = gross * 1000000 gross / 100",
    "let unused = gross / (gross - gross) gross / 100",
  ]) {
    const result = run("unverified", live, mutate(t, live, "gross / 100", change));
    assert.equal(result.obligations[0].status, "model");
    assert.equal(result.obligations[0].bothDefined, false);
    assert.match(result.error, /ArithmeticError/);
  }
  const eager = mutate(t, live, "fn fee(gross: Cents) -> Int { gross / 100 }",
    "fn first(y: Int, unused: Int) -> Int { y }\nfn fee(gross: Cents) -> Int { first(gross / 100, gross / 0) }");
  run("unverified", live, eager);
  const lazy = mutate(t, live, "gross / 100", "if gross > 0 || gross / 0 > 1 { gross / 100 } else { gross / 0 }");
  run("proved", live, lazy);
});

function scalar(t, body) {
  const path = join(scratch(t), "scalar.gamma");
  writeFileSync(path, "module Scalar\nversion 1\nfn calculate(n: Int) -> Int { " + body +
    " }\nstates v1 { terminal Done(Int) }\nmachine Counter(n: Int) { init() => { enter Done(calculate(n)) } }\n");
  return path;
}

test("negative division truncates toward zero, including a negative denominator", solver, t => {
  const base = scalar(t, "n / 3");
  run("proved", base, scalar(t, "(-n) / (-3)"));
  run("proved", base, scalar(t, "if n == -5 { -1 } else { n / 3 }"));
  const { change } = run("changed", base, scalar(t, "if n == -5 { -2 } else { n / 3 }"));
  assert.deepEqual([change.input.init.n, change.before, change.after], [-5, -1, -2]);
});

test("a helper countermodel need not be a reachable machine difference", solver, t => {
  const unused = mutate(t, intro, "states v1", "fn unused(n: Int) -> Int { n / 2 }\nstates v1");
  const result = run("unverified", unused, mutate(t, unused, "n / 2", "n / 3"));
  assert.equal(result.obligations[0].status, "model");
  assert.equal(result.change, undefined);
});

test("an unsatisfiable parameter refinement cannot prove vacuous replacement", solver, t => {
  const empty = mutate(t, intro, "self > 0", "self > 2 && self < 1");
  const next = mutate(t, empty, "Bank.pay(id, cents,", "Bank.pay(id, cents + 0,");
  const result = run("unverified", empty, next);
  assert.match(result.error, /nonempty domain/);
});

test("scalar proof classifications agree with every compiled input in a small domain", solver, async t => {
  const source = scalar(t, "(n - 5) / 3");
  const base = mutate(t, source, /fn calculate\(n: Int\)/,
    "type Small = Int where self >= 0 && self <= 10\nfn calculate(n: Small)");
  const evaluate = async file => {
    const { bindings: { calculate } } = await compile(gamma, file);
    return Array.from({ length: 11 }, (_, n) => {
      try { return calculate(n); }
      catch (error) { assert.equal(error.name, "ArithmeticError"); return "trap"; }
    });
  };
  const before = await evaluate(base);
  for (const expr of [
    "-((5 - n) / 3)",
    "((n - 5) * 3) / 9",
    "if n <= 2 { -1 } else { if n >= 8 { 1 } else { 0 } }",
    "if n < 2 { -1 } else { if n >= 8 { 1 } else { 0 } }",
    "if n == 6 { 8 } else { (n - 5) / 3 }",
    "if n == 6 { 1 / (n - 6) } else { (n - 5) / 3 }",
    "let unused = n + 9007199254740985 (n - 5) / 3",
  ]) {
    const next = mutate(t, base, "(n - 5) / 3", expr);
    const after = await evaluate(next);
    const expected = after.includes("trap") ? "unverified" : after.every((v, i) => v === before[i]) ? "proved" : "changed";
    const result = run(expected, base, next);
    if (result.change) {
      const n = result.change.input.init.n;
      assert.deepEqual([result.change.before, result.change.after], [before[n], after[n]]);
    }
  }
});

test("string atoms and Boolean models round-trip as typed Gamma data", solver, t => {
  const source = join(scratch(t), "names.gamma");
  writeFileSync(source, 'module Names\nversion 1\nfn code(who: String, active: Bool) -> String { ' +
    'if active && who == "VIP" { "ok" } else { who } }\nstates v1 { terminal Done(String) }\n' +
    'machine Example(who: String, active: Bool) { init() => { enter Done(code(who, active)) } }\n');
  const equivalent = mutate(t, source, 'active && who == "VIP" { "ok" } else { who }', 'who != "VIP" || !active { who } else { "ok" }');
  run("proved", source, equivalent);
  const { change } = run("changed", source, mutate(t, source, '"ok"', '"other"'));
  assert.deepEqual(change.input.init, { who: "VIP", active: true });
  assert.deepEqual([change.before, change.after], ["ok", "other"]);
  run("unverified", source, mutate(t, source, '"ok"', 'who + "!"'));
});

test("moving nested cases or if-let lines leaves decisions intact, changing a literal does not", t => {
  const payout = "04-bench/exp2-payout/payout.gamma";
  const moved = mutate(t, payout, "module PayoutFlow", "\n// Review only\n\nmodule PayoutFlow");
  const proof = run("proved", payout, moved);
  assert.notEqual(proof.before.digest, proof.after.digest);
  assert.deepEqual(proof.obligations, []);
  const first = mutate(t, payout, '"payout_started"', '"_m288"');
  const second = mutate(t, payout, '"payout_started"', '"_m289"');
  run("unverified", first, second);
});
