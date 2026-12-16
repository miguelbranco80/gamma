// node --test 04-bench/automatic/refine-total-guards.test.mjs
// Compare checked sources both ways, then run their original generated code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");

function program(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "choir.gamma");
  writeFileSync(path, source);
  const check = spawnSync(gamma, ["check", path], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return path;
}

function compare(status, a, b, ...options) {
  const reports = [[a, b], [b, a]].map(files => {
    const r = spawnSync(gamma, ["refine", ...files, "--json", ...options], { encoding: "utf8", timeout: 20000 });
    assert.ifError(r.error);
    const report = JSON.parse(r.stdout);
    assert.equal(report.status, status, r.stdout);
    assert.equal(r.status, status === "proved" ? 0 : 2);
    return report;
  });
  if (status === "proved") {
    assert.equal(reports[0].commonDigest, reports[1].commonDigest);
    assert.deepEqual(reports[0].obligations, []);
  }
  return reports[0];
}

function windowSource(op, helper) {
  return `module Choir
version 1
type Time { start: Int, finish: Int, room: String }
${helper ? "fn open(t: Time) -> Bool { " + helper + " }" : ""}
states v1 { terminal Blocked terminal Admitted }
machine Choir(slot: Time) {
  init() => {
    if ${helper ? "!open(slot)" : 'slot.start ' + op + ' slot.finish || slot.room == ""'} {
      enter Blocked
    } else { enter Admitted }
  }
}`;
}

async function select(file) {
  const { bindings: { choirMachine: m } } = await compile(gamma, file);
  return (start, finish, room) => {
    const args = { slot: { start, finish, room } };
    m.protocol.arguments(args);
    return m.init(args, assert.fail, 0, m.extractContext(args)).nextState.tag;
  };
}

test("a negated helper preserves every ordered boundary and the independent room check", async t => {
  const edge = Number.MAX_SAFE_INTEGER;
  const inputs = [-edge, -1, 0, 1, edge];
  for (const [op, inverse, wrong, blocked] of [
    ["<",  ">=", ">",  (x, y) => x < y],
    [">",  "<=", "<",  (x, y) => x > y],
    ["<=", ">",  ">=", (x, y) => x <= y],
    [">=", "<",  "<=", (x, y) => x >= y],
  ]) {
    const body = relation => 't.room != "" && t.start ' + relation + ' t.finish';
    const a = program(t, windowSource(op));
    const b = program(t, windowSource(op, body(inverse)));
    const bad = program(t, windowSource(op, body(wrong)));
    const good = compare("proved", a, b);
    assert.ok(good.normalizations.includes("the order or negation of total comparisons"));
    compare("unverified", a, bad);
    const [left, right, changed] = await Promise.all([a, b, bad].map(select));
    for (const x of inputs) for (const y of inputs) for (const room of ["", "west"]) {
      const expected = !room || blocked(x, y) ? "Blocked" : "Admitted";
      assert.equal(left(x, y, room), expected);
      assert.equal(right(x, y, room), expected);
      assert.equal(changed(x, y, room) !== expected, x === y && !!room);
    }
  }
});

test("a direct read retains its validated integer domain when a helper takes separate fields", async t => {
  for (const type of ["Nat", "Duration", "Instant", "AttemptId"]) {
    const typed = s => s.replace("start: Int, finish: Int", `start: ${type}, finish: ${type}`);
    const a = program(t, typed(windowSource(">=")));
    const expanded = windowSource(">=", 'room != "" && start < finish')
      .replace("t: Time)", `start: ${type}, finish: ${type}, room: String)`)
      .replace("!open(slot)", "!open(slot.start, slot.finish, slot.room)");
    const b = program(t, typed(expanded));
    compare("proved", a, b);
    for (const file of [a, b]) {
      const accept = await select(file);
      assert.equal(accept(1, 2, "north"), "Admitted");
      assert.equal(accept(1, 1, "north"), "Blocked");
    }
    if (type !== "Instant") {
      const direct = program(t, windowSource(">=")), stricter = program(t, expanded);
      compare("unverified", direct, stricter);
      assert.equal((await select(direct))(-1, 2, "north"), "Admitted");
      const check = await select(stricter);
      assert.throws(() => check(-1, 2, "north"), { name: "ProtocolError" });
    }
  }
});

const seat = `module Choir
version 1
type Seat { section: String, number: Nat }
type Card { seat: Seat }
event { Join { section: String, number: Nat, extra: Int } }
external ChoirDesk { send readonly list(n: Nat, timeout: Duration) -> Noted | TimedOut }
states v1 { Ready(Card) Pending terminal Ended }
machine Choir(card: Card) uses ChoirDesk {
  init() => enter Ready(card)
  state Ready(saved) {
    on Join(entry) => {
      if entry.section == saved.seat.section && saved.seat.number == entry.number {
        send ChoirDesk.list(saved.seat.number, timeout: 2s)
        enter Pending
      } else { stay Ready(saved) }
    }
  }
  state Pending {
    ignore Join
    on ChoirDesk.list::{Noted | TimedOut} => enter Ended
  }
}
contract { enforce assigned on ChoirDesk.list(n) => n == card.seat.number }`;
const named = seat.replace("event {", `fn accepts(s: Seat, part: String, n: Nat) -> Bool {
  n == s.number && s.section == part
}
event {`).replace("entry.section == saved.seat.section && saved.seat.number == entry.number",
  "accepts(saved.seat, entry.section, entry.number)");

async function joinChoir(file, fields = {}) {
  const { bindings: { choirMachine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  const runner = createRunner(choirMachine, store, { execSend: assert.fail, execEmit: assert.fail });
  const assigned = { section: "alto", number: 42719 };
  try {
    runner.create("a", { card: { seat: assigned } });
    const result = runner.dispatch("a", { kind: "Join", payload: { ...assigned, extra: 0, ...fields } });
    const calls = store.db.prepare("SELECT payload_json FROM outbox").all().map(row => JSON.parse(row.payload_json));
    return [result.state.tag, calls];
  } catch (e) {
    assert.equal(runner.getState("a").version, 1);
    assert.equal(store.db.prepare("SELECT count(*) n FROM outbox").get().n, 0);
    throw e;
  } finally { store.close(); }
}

test("validated nested fields can be reordered without losing an enforced request", async t => {
  const a = program(t, seat), b = program(t, named);
  const proof = compare("proved", a, b);
  assert.equal(proof.before.enforcements, 1);
  assert.equal(proof.after.ignoredEnforcements, 0);
  for (const file of [a, b]) {
    assert.deepEqual(await joinChoir(file), ["Pending", [{ n: 42719 }]]);
    assert.deepEqual(await joinChoir(file, { section: "bass" }), ["Ready", []]);
    assert.deepEqual(await joinChoir(file, { number: 42718 }), ["Ready", []]);
  }
  const changed = program(t, named.replace("n == card.seat.number", "n == card.seat.number && n != 42719"));
  compare("unverified", a, changed);
  compare("proved", a, changed, "--decisions-only");
  await assert.rejects(joinChoir(changed), { name: "ContractError" });
  const rare = program(t, named.replace("n == s.number", "n == s.number && n != 42719"));
  compare("unverified", a, rare);
  assert.deepEqual(await joinChoir(rare), ["Ready", []]);
  const used = program(t, named.replace("n == card.seat.number", "accepts(card.seat, card.seat.section, n)"));
  compare("unverified", a, used);
});

test("a signed input, a stricter validator and an unused argument can each make extraction fail", async t => {
  const signed = s => s.replace("number: Nat, extra:", "number: Int, extra:");
  const refined = s => s.replace("type Seat", "type Allowed = Nat where self != 42719\ntype Seat");
  for (const [before, after, input, error] of [
    [signed(seat), signed(named), { number: -1 }, "ProtocolError"],
    [refined(seat), refined(named).replace("part: String, n: Nat", "part: String, n: Allowed"),
      { section: "bass" }, "RefinementError"],
    [seat, named.replace("n: Nat) -> Bool", "n: Nat, unused: Int) -> Bool")
      .replace("entry.number)", "entry.number, 1 / entry.extra)"), { section: "bass" }, "ArithmeticError"],
  ]) {
    const a = program(t, before), b = program(t, after);
    compare("unverified", a, b);
    assert.deepEqual(await joinChoir(a, input), ["Ready", []]);
    await assert.rejects(joinChoir(b, input), { name: error });
  }
});

test("a changed short circuit or rebound number can expose a failure", async t => {
  const condition = "entry.section == saved.seat.section && saved.seat.number == entry.number";
  const a = program(t, seat.replace(condition, "entry.extra != 0 && 30 / entry.extra == 3"));
  const b = program(t, seat.replace(condition, "30 / entry.extra == 3 && entry.extra != 0"));
  compare("unverified", a, b);
  assert.deepEqual(await joinChoir(a), ["Ready", []]);
  await assert.rejects(joinChoir(b), { name: "ArithmeticError" });
  const rebound = s => s.replace("if ", "let n = entry.number let n = entry.extra if ")
    .replace("== entry.number", "== n").replace("entry.section, entry.number)", "entry.section, n)");
  const c = program(t, rebound(seat)), d = program(t, rebound(named));
  compare("unverified", c, d);
  assert.deepEqual(await joinChoir(c, { extra: -1 }), ["Ready", []]);
  await assert.rejects(joinChoir(d, { extra: -1 }), { name: "ProtocolError" });
});
