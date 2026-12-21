// The comparison rewrites private copies. These tests execute the two
// original builds on SQLite and separately rerun every archived query.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { launchQueries, launchQuery } from "../../compiler/bin/model/refine-launch.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { apply, edits } from "../field-trial/key.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const census = readFileSync(new URL("../field-trial/packet/baseline.gamma", import.meta.url), "utf8");
const key = edits.find(e => e.id === "9a167f0de5c4");
const text = { encoding: "utf8", maxBuffer: 16 << 20 };
const read = file => JSON.parse(readFileSync(file));
const solve = smt => execFileSync("z3", ["-in", "-smt2"], { ...text, input: smt }).trim();

function fixture(t, body) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-launch-field-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, body);
  execFileSync(gamma, ["check", file], text);
  return file;
}

function refine(before, after, expected, ...args) {
  const result = spawnSync(gamma, ["refine", before, after, "--json", ...args], { ...text, timeout: 30000 });
  assert.ifError(result.error);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, expected, result.stdout + result.stderr);
  assert.equal(result.status, expected === "proved" ? 0 : 2);
  if (args.includes("--require-migration")) {
    assert.equal(report.migration.status, "unverified");
    assert.deepEqual(report.proven, ["freshDecisionEquivalence"]);
  } else assert.deepEqual(report.proven, expected === "proved" ? ["freshDecisionEquivalence"] : []);
  return report;
}

function both(a, b, status, ...args) {
  const left = refine(a, b, status, ...args), right = refine(b, a, status, ...args);
  if (status === "proved") {
    assert.equal(left.commonDigest, right.commonDigest);
    assert.deepEqual(left.normalizations, right.normalizations);
  }
  return left;
}

function archive(before, after, count) {
  const dir = join(before, "..", "proof");
  const proof = refine(before, after, "proved", "--out", dir);
  assert.deepEqual(read(join(dir, "report.json")), proof);
  assert.equal(proof.obligations.length, count);
  assert.equal(proof.incomingMigration.status, "none");
  assert.match(proof.limits.join(" "), /exclude migrated, imported and preloaded state/);
  for (const item of proof.obligations) {
    const smt = readFileSync(join(dir, item.file), "utf8");
    assert.equal(item.kind, "launch-field");
    assert.equal(item.status, "proved");
    assert.equal(item.digest, hash(smt));
    assert.equal(solve(smt), "sat\nunsat");
    const file = item.side === "before" ? before : after;
    const plan = JSON.parse(execFileSync(gamma, ["__induction-plan", file], text));
    assert.equal(hash(plan.source), proof[item.side].digest);
    // The independent transition inventory retains both stays and entries.
    const incoming = plan.coverage.flatMap(([from, event, line, , , exits]) =>
      exits.filter(([to]) => item.states.includes(to)).map(([to, entered, exit]) =>
        ({ from, event, line, to, entered, exit })));
    assert.deepEqual(item.writers, incoming);
  }
  return proof;
}

test("Census proves both fields on both original programs and keeps the changed lookup separate", async t => {
  const a = fixture(t, census), b = fixture(t, apply(census, key));
  const proof = archive(a, b, 4), reverse = archive(b, a, 4);
  assert.notEqual(proof.before.digest, proof.after.digest);
  assert.equal(proof.commonDigest, reverse.commonDigest);
  assert.deepEqual(proof.obligations.map(o => [o.side, o.field, o.parameter]), [
    ["before", "saved.species", "start.species"], ["after", "saved.species", "start.species"],
    ["before", "saved.survey", "start.survey"], ["after", "saved.survey", "start.survey"],
  ]);
  assert.ok(proof.obligations.every(o => o.states.length === 1 && o.state === "Sending" &&
    o.type === "String" && o.writers.length === 1 && o.writers[0].event === "Count"));
  both(a, b, "unverified", "--require-migration");
  const wrong = fixture(t, apply(census, edits.find(e => e.id === "8dd1880e4ff7")));
  both(b, wrong, "unverified");

  // Trip a real timeout after a correction. The survey, species and
  // observer names deliberately differ. Check both host requests.
  for (const file of [a, b, wrong]) {
    const { bindings: { censusMachine: m } } = await compile(gamma, file);
    let now = 50;
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
    t.after(() => db.close());
    db.createInstance(m, "nest", { survey: "marsh", species: "egret", gap: 2 });
    for (const [observer, birds] of [["A", 8], ["A", 12], ["B", 11]]) {
      assert.ok(db.dispatchEvent(m, "nest", { kind: "Count", payload: { observer, birds, species: "egret" } }).accepted);
    }
    const [write] = db.claimPendingOutbox("nest", now, m.protocol.command);
    assert.deepEqual(write.payload.entry, { survey: "marsh", species: "egret", lead: "A", partner: "B", birds: 11 });
    now += write.timeoutMs;
    const reply = { kind: "Atlas.submit::TimedOut", attemptId: write.attemptId, claimGen: write.claimGen };
    assert.ok(db.dispatchEvent(m, "nest", reply).accepted);
    const [lookup] = db.claimPendingOutbox("nest", now, m.protocol.command);
    assert.deepEqual([lookup.kind, lookup.readonly, lookup.payload, lookup.timeoutMs],
      ["Atlas.find", true, { survey: "marsh", species: file === wrong ? "A" : "egret" }, 5000]);
  }
});

test("the six equivalent Census edits prove in both directions and none of the fourteen changes do", t => {
  const a = fixture(t, census);
  assert.equal(edits.filter(e => e.kind === "equivalent").length, 6);
  assert.equal(edits.length, 20);
  for (const edit of edits) {
    const b = fixture(t, apply(census, edit));
    const status = edit.kind === "equivalent" ? "proved" : "unverified";
    refine(a, b, status);
    refine(b, a, status);
  }
});

const forward = `module Forward
version 1

type Ticket { id: String, note: String }
fn stamp(value: String) -> String { value }

external Desk {
  send readonly find(code: String, note: String, timeout: Duration) -> Found | TimedOut
}
event { Begin(String) Correct(String) Move Back Reset(String) Ask(String) }
states v1 { Idle Stage(Ticket) Ready(Ticket) Waiting(String) terminal Done(String) }
machine Forward(key: String, alternate: String) uses Desk {
  init() => enter Idle
  state Idle {
    ignore Correct, Move, Back, Reset, Ask
    on Begin(note) => {
      let box = Ticket { id: key, note: note }
      enter Stage(box)
    }
  }
  state Stage(row) {
    ignore Begin, Back, Ask, Reset
    on Correct(note) => stay Stage(row with { note: note })
    on Move => {
      let next = row
      enter Ready(next)
    }
  }
  state Ready(row) {
    ignore Begin, Move
    on Back => enter Stage(row)
    on Correct(note) => stay Ready(row with { note: note })
    on Reset(fresh) => enter Ready(row with { note: fresh })
    on Ask(subject) => {
      if subject == key {
        let issued = stamp(key)
        send Desk.find(issued, row.note, timeout: 1s)
        enter Waiting(key)
      } else { stay Ready(row) }
    }
  }
  state Waiting(topic) {
    ignore Begin, Correct, Move, Back, Reset, Ask
    on Desk.find::{Found | TimedOut} => enter Done(topic)
  }
}`;
const saved = text => text.replace("subject == key", "subject == row.id")
  .replace("stamp(key)", "stamp(row.id)").replace("Waiting(key)", "Waiting(row.id)");

async function execute(file, subject = "actual", restore) {
  const { bindings: { forwardMachine: m } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "oracle", nowMs: () => 300 });
  try {
    store.createInstance(m, "topic", { key: "actual", alternate: "other" });
    for (const [kind, payload] of [["Begin", "other"], ["Correct", "staged"], ["Move"],
      ["Back"], ["Move"], ["Correct", "corrected"], ["Reset", "fresh"], ["Ask", subject]]) {
      if (kind === "Ask" && restore) restore(store.db);
      assert.ok(store.dispatchEvent(m, "topic", { kind, payload }).accepted);
    }
    const calls = store.claimPendingOutbox("topic", 300, m.protocol.command);
    return { state: store.getState("topic").state, calls: calls.map(c => c.payload) };
  } finally { store.close(); }
}

test("a condition, helper argument and saved return use the same field across seven writes", async t => {
  const a = fixture(t, forward), b = fixture(t, saved(forward));
  const proof = archive(a, b, 2);
  assert.equal(proof.commonDigest, refine(b, a, "proved").commonDigest);
  for (const item of proof.obligations) {
    assert.deepEqual(item.states, ["Ready", "Stage"]);
    assert.equal(item.writers.length, 7);
    assert.ok(item.writers.some(w => w.from === w.to && w.entered));
    assert.ok(item.writers.some(w => !w.entered));
  }
  for (const file of [a, b]) {
    assert.deepEqual(await execute(file), { state: { tag: "Waiting", value: "actual" },
      calls: [{ code: "actual", note: "fresh" }] });
    assert.deepEqual(await execute(file, "other"), { state: { tag: "Ready", value: { id: "actual", note: "fresh" } },
      calls: [] });
  }
});

test("a well-typed checkpoint restored outside the fresh proof can distinguish the two sources", async t => {
  const a = fixture(t, forward), b = fixture(t, saved(forward));
  both(a, b, "proved");
  const restore = db => {
    const update = db.prepare("UPDATE envelopes SET state_json=json_set(state_json, '$.value.id', 'legacy')");
    assert.equal(update.run().changes, 1);
  };
  assert.deepEqual(await execute(a, "actual", restore), {
    state: { tag: "Waiting", value: "actual" }, calls: [{ code: "actual", note: "fresh" }],
  });
  assert.deepEqual(await execute(b, "actual", restore), {
    state: { tag: "Ready", value: { id: "legacy", note: "fresh" } }, calls: [],
  });
});

test("an init field stays equal through a partial update with no remote operation", t => {
  const template = `module ScalarAlias
version 1
type Note { token: Int, mark: String }
event { Change(String) Close }
states v1 { Live(Note) terminal Result(Int) }
machine ScalarAlias(key: Int, other: Int) {
  init(mark: String) => enter Live(Note { token: key, mark: mark })
  state Live(n) {
    on Change(new_mark) => stay Live(n with { mark: new_mark })
    on Close => enter Result(key)
  }
}`;
  for (const type of ["Int", "Nat", "String", "Bool", "Instant", "Duration"]) {
    const body = template.replaceAll("Int", type);
    const a = fixture(t, body), b = fixture(t, body.replace("Result(key)", "Result(n.token)"));
    const proof = both(a, b, "proved");
    assert.equal(proof.obligations.length, 2);
    for (const { writers, type: actual } of proof.obligations) {
      assert.equal(actual, type);
      assert.deepEqual(writers.map(w => [w.from, w.event, w.entered]), [[null, null, true], ["Live", "Change", false]]);
    }
    const changed = body.replace("token: key", "token: other").replace("Result(key)", "Result(n.token)");
    both(a, fixture(t, changed), "unverified");
  }
});

test("explicit copies in an update and a constructor preserve the original field", async t => {
  const copy = forward.replace("stay Stage(row with { note: note })", "stay Stage(row with { id: row.id, note: note })")
    .replace("enter Ready(next)", "enter Ready(Ticket { id: row.id, note: next.note })");
  const a = fixture(t, copy), b = fixture(t, saved(copy));
  const proof = both(a, b, "proved");
  assert.deepEqual(proof.obligations.map(o => o.state), ["Ready", "Ready", "Stage", "Stage"]);
  assert.ok(proof.obligations.every(o => o.writers.length === 7));
  assert.deepEqual(await execute(a), await execute(b));
});

test("changing any incoming assignment, including a re-entry, invalidates the field on either side", async t => {
  const original = fixture(t, forward);
  const altered = fixture(t, saved(forward).replace("enter Ready(row with { note: fresh })",
    "enter Ready(row with { id: fresh, note: fresh })"));
  both(original, altered, "unverified");
  assert.deepEqual((await execute(original)).calls, [{ code: "actual", note: "fresh" }]);
  assert.deepEqual(await execute(altered), { state: { tag: "Ready", value: { id: "fresh", note: "fresh" } }, calls: [] });
  for (const source of [
    forward.replace("enter Ready(next)", "enter Ready(Ticket { id: row.note, note: next.note })"),
    forward.replace("stay Stage(row with { note: note })", "stay Stage(row with { id: row.note, note: note })"),
    forward.replace("enter Ready(row with { note: fresh })", "enter Ready(row with { id: fresh })"),
    forward.replace("stay Stage(row with { note: note })", "stay Stage(row with { id: note })"),
    forward.replace("stay Ready(row with { note: note })", "stay Ready(row with { id: note })"),
    forward.replace("on Back => enter Stage(row)", "on Back => enter Stage(row with { id: alternate })"),
    forward.replace("enter Stage(box)", "if note == alternate { enter Stage(Ticket { id: alternate, note: note }) } else { enter Stage(box) }"),
    forward.replace("on Begin(note)", "on Begin(key)").replace("id: key, note: note", "id: key, note: key"),
    forward.replace("let box =", "let key = note let box ="),
    forward.replace("if subject == key", "let key = alternate if subject == key"),
    forward.replace("if subject == key", 'let row = Ticket { id: alternate, note: "other" } if subject == key'),
    forward.replace("stamp(key)", "if subject == key { let key = alternate stamp(key) } else { key }"),
    forward.replace("fn stamp", 'fn compose(value: String) -> String { "other" }\nfn stamp')
      .replace("id: key, note:", "id: compose(key), note:"),
  ]) {
    const a = fixture(t, source), b = fixture(t, saved(source));
    both(a, b, "unverified");
    assert.notDeepEqual(await execute(a), await execute(b));
  }
});

test("an unrelated partial update and two agreeing constructors are allowed, a changed helper or guard is visible", async t => {
  const agree = forward.replace("enter Stage(box)",
    "if note == alternate { enter Stage(Ticket { id: key, note: alternate }) } else { enter Stage(box) }")
    .replace("stay Stage(row with { note: note })", "stay Stage(row with { id: key, note: note })");
  const a = fixture(t, agree), b = fixture(t, saved(agree));
  const result = both(a, b, "proved");
  assert.equal(result.obligations[0].writers.length, 8);
  assert.deepEqual(await execute(a), await execute(b));
  const changed = fixture(t, saved(agree).replace("-> String { value }", '-> String { "different" }'));
  both(a, changed, "unverified");
  assert.deepEqual((await execute(changed)).calls, [{ code: "different", note: "fresh" }]);
  const guard = "\ncontract { enforce subject on Desk.find(code, note) => code == key }";
  const good = fixture(t, forward + guard), blocked = fixture(t, saved(forward) + guard.replace("== key", "== alternate"));
  both(good, blocked, "unverified");
  both(good, blocked, "proved", "--decisions-only");
  assert.equal((await execute(good)).calls.length, 1);
  await assert.rejects(execute(blocked), { name: "ContractError" });
});

test("the induction independently catches an omitted predecessor and a changed update in the scalar plan", async t => {
  const a = fixture(t, forward), b = fixture(t, saved(forward));
  const { queries } = JSON.parse(execFileSync(gamma, ["__refine-plan", a, b], text));
  const plan = inductionPlan(gamma, a, undefined, { events: true });
  const { bindings: { forwardMachine: machine }, digest } = await compile(gamma, a);
  const p = { machine, info: { digest, file: a } };
  const [q] = queries;
  assert.equal(solve(launchQuery(plan, p, q).smt), "sat\nunsat");
  assert.throws(() => launchQueries(gamma, [p, p], [q]), /Unpaired/);
  assert.throws(() => launchQueries(gamma, [p, p], [...queries, ...queries]), /Unpaired/);
  assert.throws(() => launchQuery({ ...plan, digest: "different" }, p, q), /Incomplete/);
  assert.throws(() => launchQuery(plan, p, { ...q, type: "Bool" }), /type/);
  const narrower = launchQuery(plan, p, { ...q, states: ["Ready"] });
  assert.equal(solve(narrower.smt), "sat\nsat");
  const incomplete = structuredClone(plan);
  incomplete.handlers = incomplete.handlers.filter(h => h.event !== "Reset");
  assert.throws(() => launchQuery(incomplete, p, q), /Incomplete/);
  for (const event of ["Begin", "Correct", "Move", "Reset", "Back"]) {
    const changed = structuredClone(plan);
    const h = changed.handlers.find(h => h.event === event);
    h.routes[0].updates[q.field] = h.vars["start.alternate"];
    assert.equal(solve(launchQuery(changed, p, q).smt), "sat\nsat", event);
    h.routes[0].when = "false";
    assert.equal(solve(launchQuery(changed, p, q).smt), event === "Begin" ? "unsat\nsat" : "sat\nsat", event);
    delete h.routes[0].updates[q.field];
    assert.throws(() => launchQuery(changed, p, q), /Missing incoming/);
  }
});

test("a v2 migration can supply a different saved ID even when the current writer is unchanged", async t => {
  const schema = forward.match(/^states v1 .+$/m)[0];
  const upgrade = forward.replace("version 1", "version 2").replace(schema,
    schema + "\n" + schema.replace("v1", "v2") + `
migrate v1 -> v2 {
  Idle => Idle
  Stage(x) => Stage(x)
  Ready(x) => Ready(x)
  Waiting(x) => Waiting(x)
  Done(x) => Done(x)
}`);
  const a = fixture(t, upgrade), b = fixture(t, saved(upgrade));
  both(a, b, "unverified");
  both(fixture(t, forward), b, "unverified");
  const changed = fixture(t, saved(upgrade).replace("Ready(x) => Ready(x)", 'Ready(x) => Ready(x with { id: "altered" })'));
  both(a, changed, "unverified");
  const ctx = { key: "actual", alternate: "other" };
  const old = { tag: "Ready", value: { id: "legacy", note: "old" } };
  async function resume(file) {
    const { bindings: { forwardMachine: m } } = await compile(gamma, file);
    m.protocol.state(1, old);
    const state = m.migrate(1, old, ctx);
    m.protocol.state(2, state);
    const step = m.step(state, { kind: "Ask", payload: "actual" }, () => 1, 50, ctx);
    return [state.value.id, step.nextState.tag, step.outboxCmds.length];
  }
  assert.deepEqual(await resume(a), ["legacy", "Waiting", 1]);
  assert.deepEqual(await resume(b), ["legacy", "Ready", 0]);
  assert.deepEqual(await resume(changed), ["altered", "Ready", 0]);
});
