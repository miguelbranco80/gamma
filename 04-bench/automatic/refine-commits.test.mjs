// node --test 04-bench/automatic/refine-commits.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };

const move = "stay Held(saved with { width: edit.size })";
const skip = `if edit.size == saved.width { stay Held(saved) } else { ${move} }`;
const full = "card.city == city && card.bay == saved.place.bay && card.wide == saved.place.wide";
const bind = `let expected = Access { bay: saved.place.bay, city: city, wide: saved.place.wide }`;
const source = (update = move, test = full, prelude = "") => `module Permit
version 1
type Access { city: String, bay: Nat, wide: Bool }
type Wait { place: Access, width: Nat, proof: Option<Access> }
event { Update { size: Nat } Present(Access) }
external Log { emit revised(size: Nat) }
states v1 { Held(Wait) terminal Opened(Access) terminal Refused(Wait) terminal Closed }
machine Permit(city: String) uses Log {
  init(start: Wait) => enter Held(start)
  state Held(saved) after 4s => Expire {
    on Update(edit) => { ${update} }
    on Present(card) => {
      ${prelude}
      if ${test} { enter Opened(card) } else { enter Refused(saved) }
    }
    on Expire => enter Closed
  }
}`;

function file(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-permit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "permit.gamma");
  writeFileSync(path, text);
  const check = spawnSync(gamma, ["check", path], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  return path;
}

function pair(before, after, status, checks = {}) {
  for (const files of [[before, after], [after, before]]) {
    const r = spawnSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20_000 });
    assert.ifError(r.error);
    assert.equal(r.status, status === "proved" ? 0 : 2, r.stdout + r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(result.status, status);
    if (checks.proved) {
      assert.deepEqual(result.obligations.map(o => [o.kind, o.label, o.status]),
        checks.proved.map(event => ["reaction", "Held on " + event, "proved"]));
    }
    if (checks.model !== undefined) {
      const [failure] = result.obligations.filter(o => o.status === "model");
      assert.equal(failure?.bothDefined, checks.model, r.stdout);
    }
    if (checks.error) assert.match(result.error, checks.error);
  }
}

const max = Number.MAX_SAFE_INTEGER;
const card = { bay: max, city: "Lisbon", wide: true };
const start = { place: { ...card, city: "Porto" }, width: 9, proof: { tag: "Some", value: card } };

async function permit(t, path) {
  const { bindings: { permitMachine } } = await compile(gamma, path);
  let now = 0;
  const log = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => now, bootId: "one" });
  t.after(() => store.close());
  const runner = createRunner(permitMachine, store, { execSend: assert.fail, execEmit: v => log.push(v) });
  runner.create("a", { city: card.city, start });
  now = 123;
  return {
    log,
    read: () => runner.getState("a").state,
    wake: () => runner.wake("a"),
    update: size => runner.dispatch("a", { kind: "Update", payload: { size } }).state.value,
    due: () => runner.wake("a").dueAtMs,
    present: payload => runner.dispatch("a", { kind: "Present", payload }).state,
    async expire() { now = 4000; await runner.pump("a"); return runner.getState("a").state.tag; },
  };
}

test("changing a pure branch preserves every selected field, immutable input and timer", solver, async t => {
  const a = file(t, source()), b = file(t, source(skip, "card == expected", bind));
  pair(a, b, "proved", { proved: ["Update", "Present"] });
  for (const path of [a, b]) {
    const app = await permit(t, path);
    for (const size of [9, 0, max, max, 7]) {
      assert.deepEqual(app.update(size), { ...start, width: size });
      assert.equal(app.due(), 4000);
    }
    assert.equal(await app.expire(), "Closed");
    assert.deepEqual((await permit(t, path)).present(card), { tag: "Opened", value: card });
    for (const wrong of [start.place, { ...card, bay: max - 1 }, { ...card, wide: false }]) {
      assert.deepEqual((await permit(t, path)).present(wrong), { tag: "Refused", value: start });
    }
  }
  for (const test of [bind.replace("city: city", "city: saved.place.city"), bind.replace("saved.place.wide", "false")]) {
    const wrong = file(t, source(move, "card == expected", test));
    pair(a, wrong, "unverified", { model: true });
    assert.equal((await permit(t, wrong)).present(card).tag, "Refused");
  }
});

test("an equal payload does not excuse a new timer, different state, effect or dropped field", solver, async t => {
  const a = file(t, source());
  const reentry = file(t, source(skip.replace("stay Held(saved)", "enter Held(saved)")));
  pair(a, reentry, "unverified", { model: true });
  const reset = await permit(t, reentry);
  assert.deepEqual(reset.update(9), start);
  assert.equal(reset.due(), 4123);
  assert.equal(await reset.expire(), "Held");
  const dropped = file(t, source(skip.replace("Held(saved)", "Held(saved with { proof: None })")));
  pair(a, dropped, "unverified", { model: true });
  assert.deepEqual((await permit(t, dropped)).update(9).proof, { tag: "None" });
  const closed = file(t, source(skip.replace("stay Held(saved)", "enter Closed")));
  pair(a, closed, "unverified", { model: true });
  const ended = await permit(t, closed);
  ended.update(9);
  assert.equal(ended.read().tag, "Closed");
  const effect = file(t, source(skip.replace("stay Held(saved)", "emit Log.revised(edit.size) stay Held(saved)")));
  pair(a, effect, "unverified");
  const sent = await permit(t, effect);
  assert.deepEqual(sent.update(9), start);
  assert.equal(sent.log.length, 1);
  pair(a, file(t, source(skip).replace("after 4s", "after 5s")), "unverified");
  pair(a, file(t, source(skip).replace("Expire => enter Closed",
    "Expire => if true { enter Closed } else { stay Held(saved) }")), "unverified");
});

test("a failing calculation or empty input cannot disappear behind the chosen branch", solver, async t => {
  const a = file(t, source());
  const safe = `if edit.size == 0 { ${move} } else { let unused = 12 / edit.size ${move} }`;
  pair(a, file(t, source(safe)), "proved", { proved: ["Update"] });
  const unsafe = file(t, source(safe.replace("12 / edit.size", "12 / (edit.size - 1)")));
  pair(a, unsafe, "unverified", { model: false });
  const app = await permit(t, unsafe);
  assert.throws(() => app.update(1), { name: "ArithmeticError" });
  assert.deepEqual(app.read(), { tag: "Held", value: start });
  assert.equal(app.due(), 4000);
  const empty = body => file(t, source(body).replace("event { Update { size: Nat",
    "type Empty = Nat where self < 0\nevent { Update { size: Empty"));
  pair(empty(move), empty(skip), "unverified", { error: /nonempty domain/ });
});

test("a pending read survives a redundant stay and disappears on cancellation or reentry", solver, async t => {
  const watching = body => file(t, source(body)
    .replace("external Log {", "external Log { send readonly watch(timeout: Duration) -> Seen | TimedOut")
    .replace("=> enter Held(start)", "=> { send Log.watch(timeout: 6s) enter Held(start) }")
    .replace("on Expire", "on Log.watch::{Seen | TimedOut} => stay Held(saved)\n    on Expire"));
  const a = watching(move), b = watching(skip);
  pair(a, b, "proved", { proved: ["Update"] });
  for (const path of [a, b]) {
    const app = await permit(t, path);
    assert.deepEqual(app.update(9), start);
    assert.equal(app.wake().kind, "RunnableNow");
  }
  for (const [edit, due] of [["cancel 1 stay Held(saved)", 4000], ["enter Held(saved)", 4123]]) {
    const bad = watching(skip.replace("stay Held(saved)", edit));
    pair(a, bad, "unverified");
    const app = await permit(t, bad);
    assert.equal(app.wake().kind, "RunnableNow");
    assert.deepEqual(app.update(9), start);
    assert.equal(app.due(), due);
  }
});
