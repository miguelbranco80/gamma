// Independent expectations for checked, single-event scalar substitutions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile, hash } from "../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-handler-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function program(t, source, library) {
  const dir = scratch(t), file = join(dir, "app.gamma");
  if (library) writeFileSync(join(dir, "lib.gamma"), library);
  writeFileSync(file, source);
  const checked = spawnSync(gamma, ["check", file], { encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  return file;
}

function inspect(expected, before, after, { args = [], env } = {}) {
  const p = spawnSync(gamma, ["refine", before, after, "--json", ...args], { encoding: "utf8", env, timeout: 20000 });
  assert.ifError(p.error);
  assert.equal(p.status, expected === "proved" ? 0 : 2, p.stdout + p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.status, expected);
  assert.deepEqual(result.proven, expected === "proved" ? ["freshDecisionEquivalence"] : []);
  assert.equal(result.change, undefined);
  return result;
}

const base = `module Relay
version 1
type Ticket { units: Nat, due: Instant, ready: Bool }
type Nonempty = String where self != ""
event { Offer { item: String, units: Nat, ready: Bool } }
external Dock { send readonly find(job: String, item: String, units: Nat, timeout: Duration) -> Found | TimedOut }
states v1 { Gate(Ticket) Sent(Nat) terminal Arrived(Nat) terminal Closed }
machine Relay(job: String, item: String, n: Int) uses Dock {
  init(units: Nat, due: Instant, ready: Bool) => enter Gate(Ticket { units: units, due: due, ready: ready })
  state Gate(saved) after 5s => Expire {
    on Expire => enter Closed
    on Offer(incoming) => {
      if now >= saved.due { enter Closed }
      else if incoming.item != item || incoming.units != saved.units { stay Gate(saved) }
      else if !(saved.ready || incoming.ready) { enter Closed }
      else {
        send Dock.find(job, item, saved.units, timeout: 2s)
        enter Sent(saved.units)
      }
    }
  }
  state Sent(count) {
    ignore Offer
    on Dock.find::Found => enter Arrived(count)
    on Dock.find::TimedOut => enter Closed
  }
}
view v1 -> Bool { Gate | Sent | Closed => false Arrived => true }`;
const helper = "fn reject(a: String, b: String, x: Nat, y: Nat) -> Bool { a != b || x != y }";
const call = "reject(item, incoming.item, incoming.units, saved.units)";
const rewritten = base.replace("states v1", helper + "\nstates v1")
  .replace("now >= saved.due", "saved.due <= now")
  .replace("incoming.item != item || incoming.units != saved.units", call)
  .replace("!(saved.ready || incoming.ready)", "!incoming.ready && !saved.ready")
  .replace("job, item, saved.units", "job, incoming.item, incoming.units")
  .replace("Sent(saved.units)", "Sent(incoming.units)");

async function execute(file, offered, now = 1, item = "box", n = 0) {
  const { bindings: { relayMachine } } = await compile(gamma, file);
  let clock = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => clock });
  const runner = createRunner(relayMachine, store, { execEmit: assert.fail, execSend: assert.fail });
  try {
    runner.create("one", { job: "run", item, n, units: 2, due: 1000, ready: false });
    clock = now;
    runner.dispatch("one", { kind: "Offer", payload: offered });
    const state = runner.getState("one").state;
    const [command] = store.claimPendingOutbox("one", now, relayMachine.protocol.command);
    return { state, wake: runner.wake("one")?.dueAtMs, command: command &&
      [command.attemptId, command.kind, command.payload, command.timeoutMs] };
  } finally { store.close(); }
}

const offer = { item: "box", units: 2, ready: true };
test("earlier tests justify both the queued command and the saved payload", solver, async t => {
  const before = program(t, base), after = program(t, rewritten);
  const dir = join(scratch(t), "proof");
  const result = inspect("proved", before, after, { args: ["--out", dir] });
  assert.equal(inspect("proved", after, before).commonDigest, result.commonDigest);
  assert.equal(result.obligations.length, 1);
  const [proof] = result.obligations;
  assert.equal(proof.label, "Gate on Offer");
  assert.equal(proof.status, "proved");
  const input = readFileSync(join(dir, proof.file), "utf8");
  assert.equal(hash(input), proof.digest);
  assert.equal(spawnSync("z3", ["-in", "-smt2"], { input, encoding: "utf8" }).stdout.trim(), "sat\nunsat");
  for (const file of [before, after]) {
    const sent = await execute(file, offer, 999);
    assert.deepEqual(sent.state, { tag: "Sent", value: 2 });
    assert.deepEqual(sent.command, [1, "Dock.find", { job: "run", item: "box", units: 2 }, 2000]);
    for (const wrong of [{ item: "other" }, { units: 1 }, { units: 3 }]) {
      const waiting = await execute(file, { ...offer, ...wrong });
      assert.equal(waiting.wake, 5000);
      assert.equal(waiting.state.tag, "Gate");
      assert.equal(waiting.command, undefined);
    }
    assert.equal((await execute(file, offer, 1000)).state.tag, "Closed");
    assert.equal((await execute(file, { ...offer, ready: false })).state.tag, "Closed");
  }
});

test("a path model is not evidence of a successful fresh execution", solver, async t => {
  const before = program(t, base);
  for (const [from, to] of [
    ["a != b || x != y", "a != b && x != y"], ["saved.due <= now", "saved.due < now"],
    ["!incoming.ready && !saved.ready", "!incoming.ready || !saved.ready"],
    ["job, incoming.item", "incoming.item, job"], ["timeout: 2s", "timeout: 3s"],
    ["Sent(incoming.units)", "Sent(0)"],
  ]) {
    const result = inspect("unverified", before, program(t, rewritten.replace(from, to)));
    assert.equal(result.obligations[0].status, "model");
    assert.equal(result.obligations[0].bothDefined, true);
    assert.match(result.error, /fresh start/);
  }
  const wrong = program(t, rewritten.replace("x != y", "x > y"));
  const r = inspect("unverified", before, wrong);
  const m = r.obligations[0].assignment;
  assert.ok(m["incoming.units"] < m["saved.units"]);
  assert.equal((await execute(wrong, { ...offer, units: 1 })).state.value, 1);
});

function extraArgument(type, expression) {
  return rewritten.replace("y: Nat)", "y: Nat, unused: " + type + ")")
    .replace(call, call.slice(0, -1) + ", " + expression + ")");
}

test("a defined countermodel on one path can still trap on the other path", solver, async t => {
  const alwaysClosed = program(t, base.replace("now >= saved.due", "now >= saved.due || now < saved.due"));
  const traps = program(t, extraArgument("Int", "1 / (n - n)"));
  for (const [a, b, reference] of [[alwaysClosed, traps, "before"], [traps, alwaysClosed, "after"]]) {
    const result = inspect("unverified", a, b);
    const [model] = result.obligations;
    assert.equal(model.kind, "reaction");
    assert.equal(model.reference, reference);
    assert.equal(model.bothDefined, true);
    assert.match(model.modelScope, new RegExp("expressions on the " + reference + " path"));
    assert.ok(result.limits.some(line => line.includes("bothDefined")));
  }
  assert.equal((await execute(alwaysClosed, offer)).state.tag, "Closed");
  await assert.rejects(execute(traps, offer), { name: "ArithmeticError" });
});

test("eager helper arguments and runtime validators can fail on admitted inputs", solver, async t => {
  const before = program(t, base);
  for (const [source, failure, item, n] of [
    [rewritten.replace("reject(a: String", "reject(a: Nonempty"), "RefinementError", "", 0],
    [extraArgument("Int", "1 / n"), "ArithmeticError", "box", 0],
    [extraArgument("Nat", "n"), "ProtocolError", "box", -1],
  ]) {
    const after = program(t, source);
    const result = inspect("unverified", before, after);
    assert.equal(result.obligations[0].bothDefined, false);
    await assert.rejects(execute(after, { ...offer, item }, 1, item, n), { name: failure });
    // The same newly partial computation is skipped on the expiry branch.
    assert.equal((await execute(after, { ...offer, item }, 1000, item, n)).state.tag, "Closed");
  }
});

test("rechecking catches changed protocols, pending work, helper uses and enforcement", solver, t => {
  const before = program(t, base);
  for (const [from, to] of [
    ["after 5s", "after 6s"], ["stay Gate(saved)", "enter Gate(saved)"],
    ["Found => enter Arrived(count)", "Found => enter Closed"],
    ["send Dock.find", "send Dock.find(job, item, saved.units, timeout: 2s) send Dock.find"],
    ["units: Nat, due", "units: Int, due"], ["Sent(Nat)", "Sent(Int)"],
    ["Arrived => true", 'Arrived => reject("x", "x", 1, 1)'],
  ]) inspect("unverified", before, program(t, rewritten.replace(from, to)));
  const shared = (source, threshold) => program(t, source
    .replace("states v1", "fn visible(n: Nat) -> Bool { n > " + threshold + " }\nstates v1")
    .replace("Arrived => true", "Arrived(n) => visible(n)"));
  inspect("unverified", shared(base, 1), shared(rewritten, 2));
  const rule = "\ncontract { enforce subject on Dock.find(j, i, u) => j == job }";
  const guarded = program(t, base + rule);
  inspect("proved", guarded, program(t, rewritten + rule));
  const changed = program(t, rewritten + rule.replace("j == job", "reject(j, job, u, u)"));
  for (const pair of [[guarded, changed], [changed, guarded]]) {
    assert.match(inspect("unverified", ...pair).error, /enforcement/);
    inspect("proved", ...pair, { args: ["--decisions-only"] });
  }
});

const select = "total >= 3 && (r.enabled || saved == 1)";
function gate(cond, reverse = false) {
  return `module Rank
version 1
type Small = Nat where self <= 3
event { Try { n: Small, enabled: Bool } }
states v1 { Open(Small) terminal Yes terminal No }
machine Rank() {
  init(start: Small) => enter Open(start)
  state Open(saved) {
    on Try(r) => {
      let total = saved + r.n
      if ${cond} { enter ${reverse ? "No" : "Yes"} } else { enter ${reverse ? "Yes" : "No"} }
    }
  }
}`;
}

async function decide(file) {
  const { bindings: { rankMachine: m } } = await compile(gamma, file);
  return (saved, n, enabled) => {
    const state = m.init({ start: saved }, assert.fail, 0, {}).nextState;
    const event = { kind: "Try", payload: { n, enabled } };
    m.protocol.state(1, state);
    m.protocol.event(event);
    return m.step(state, event, assert.fail, 0, {}).nextState.tag;
  };
}

test("branch reversal and short-circuit proofs agree with the complete small domain", solver, async t => {
  const before = program(t, gate(select));
  for (const [test, reverse] of [
    ["total < 3 || (!r.enabled && saved != 1)", true],
    ["total <= 3 || (!r.enabled && saved != 1)", true],
    ["total < 3 || (!r.enabled && saved != 1)", false],
    [select + " && (r.n == 0 || r.n / r.n == 1)", false],
    [select + " && (r.n / r.n == 1 || r.n == 0)", false],
    [select + " && r.n <= 3", false],
  ]) {
    const after = program(t, gate(test, reverse));
    const run = await decide(after);
    let same = true;
    for (let x = 0; x <= 3; x++) for (let y = 0; y <= 3; y++) for (const enabled of [false, true]) {
      const expected = x + y >= 3 && (enabled || x === 1) ? "Yes" : "No";
      try { if (run(x, y, enabled) !== expected) same = false; }
      catch (error) { assert.equal(error.name, "ArithmeticError"); same = false; }
    }
    inspect(same ? "proved" : "unverified", before, after);
  }
  const wide = test => program(t, gate(test).replace(" where self <= 3", ""));
  const a = wide(select), b = wide("3 <= total && (saved == 1 || r.enabled)");
  inspect("proved", a, b);
  for (const file of [a, b]) {
    const run = await decide(file);
    assert.throws(() => run(Number.MAX_SAFE_INTEGER, 1, true), { name: "ArithmeticError" });
  }
});

test("shadowing, imports, an empty type and a missing solver cannot certify a change", async t => {
  const shadow = source => program(t, source.replace("send Dock.find", "let item = job send Dock.find"));
  const x = shadow(base), y = shadow(rewritten);
  inspect("unverified", x, y);
  assert.equal((await execute(x, offer)).command[2].item, "run");
  assert.equal((await execute(y, offer)).command[2].item, "box");
  const old = gate(select), next = gate("3 <= total && (saved == 1 || r.enabled)");
  const lib = 'module Test\nversion 1\nfn allowed(x: Int) -> Bool { x >= 4 }';
  const imported = source => program(t, source.replace("type Small", 'use "lib.gamma"\ntype Small'), lib);
  inspect("unverified", imported(old), imported(next.replace("3 <= total", "Test.allowed(total)")));
  const empty = source => program(t, source.replace("self <= 3", "self > 4 && self <= 3"));
  const result = inspect("unverified", empty(old), empty(next));
  if (!solver.skip) assert.match(result.error, /nonempty domain/);
  const dir = scratch(t);
  symlinkSync(process.execPath, join(dir, "node"));
  assert.match(inspect("unverified", program(t, old), program(t, next), { env: { ...process.env, PATH: dir } }).error, /z3/);
});
