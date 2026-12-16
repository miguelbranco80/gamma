// Check the control model and an independent generated executable. Changes
// to a saved value alone should be visible before the next branch is taken.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { graph, readArchive } from "../../compiler/bin/model/control-archive.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function check(t, source, policy = null, expected = policy ? "bounded" : "analyzed") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-bit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "actor.gamma"), out = join(dir, "graph");
  writeFileSync(file, policy ? source + "\n" + policy : source);
  const options = policy ? [] : ["--automatic"];
  const p = invoke(dir, gamma, ["verify", file, "--out", out, "--json", ...options]);
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, expected, p.stderr + p.stdout.slice(0, 1200));
  assert.equal(p.status, expected === "counterexample" ? 1 : 0);
  return {
    report, out, file,
    async probe(edited = source) {
      writeFileSync(file, edited);
      return crosscheck(gamma, file, out);
    },
  };
}

function database(t) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  t.after(() => db.close());
  return db;
}
const claim = (db, machine) => db.claimPendingOutbox("x", 0, machine.protocol.command);
const answer = (db, machine, c, payload) => db.dispatchEvent(machine, "x", {
  kind: c.kind + "::Ready", payload, attemptId: c.attemptId, claimGen: c.claimGen,
});

const permit = `module Permit
version 1
type CallAnswer { code: String }
external Gate { send readonly check(key: String, timeout: Duration) -> Ready(CallAnswer) | TimedOut }
states v1 { Waiting terminal Done }
machine Permit(person: String, other: String) uses Gate {
  init() => {
    send Gate.check(person, timeout: 2s)
    enter Waiting
  }
  state Waiting {
    on Gate.check::Ready(row) => {
      if person == person && row.code == row.code { enter Done } else { stay Waiting }
    }
    on Gate.check::TimedOut => enter Done
  }
}`;

test("reflexive reads remove a false deadlock while unrelated names still branch", async t => {
  const original = check(t, permit);
  assert.deepEqual(original.report.inputCoverage.openGuards, []);
  assert.equal((await original.probe()).status, "sampled");
  check(t, permit, "contract { invariant active: always (in Waiting ==> pending(Gate.check)) }");
  const other = check(t, permit.replace("person == person", "person == other"), null, "counterexample");
  for (const edited of [other, check(t, permit.replace("row.code == row.code", "row.code != row.code"), null, "counterexample")]) {
    assert.match(edited.report.diagnostics[0].message, /Deadlock/);
    assert.equal(edited.report.trace.at(-1).event, "Gate.check::Ready");
  }
  for (const [example, outcome] of [[original, "Done"], [other, "Waiting"]]) {
    const { bindings: { permitMachine: m } } = await compile(gamma, example.file);
    const db = database(t);
    db.createInstance(m, "x", { person: "A", other: "B" });
    answer(db, m, claim(db, m)[0], { code: "ok" });
    assert.equal(db.getState("x").state.tag, outcome);
    assert.deepEqual(claim(db, m), []);
  }
});

const pair = `module Pair
version 1
external Gate { send readonly check(key: String, timeout: Duration) -> Ready | TimedOut lanes(a, b) }
states v1 { Waiting(Bool) terminal Passed terminal Failed }
machine Pair uses Gate {
  init() => {
    send Gate.check.a("left", timeout: 3s)
    send Gate.check.b("right", timeout: 3s)
    enter Waiting(false)
  }
  state Waiting(one) {
    on Gate.check.a::Ready | Gate.check.b::Ready => {
      let done = one == true
      if done { enter Passed } else { stay Waiting(true) }
    }
    on Gate.check.a::TimedOut | Gate.check.b::TimedOut => enter Failed
  }
}`;
const conditions = `contract {
  invariant both: always (in Passed ==> (seen(Gate.check.a::Ready) && seen(Gate.check.b::Ready)))
  invariant other: always (in Waiting ==> (pending(Gate.check.a) || pending(Gate.check.b)))
  witness done: in Passed
}`;

test("two positive replies are possible, losing the sibling stalls and accepting one breaks the owner's rule", async t => {
  const clean = check(t, pair);
  assert.deepEqual(clean.report.projection.savedBooleans, { value: ["Waiting"] });
  assert.deepEqual(clean.report.inputCoverage.openGuards, []);
  assert.equal((await clean.probe()).status, "sampled");
  const good = check(t, pair, conditions);
  assert.deepEqual(good.report.witnesses[0].trace.map(s => s.savedBooleans), [{ value: false }, { value: true }, {}]);

  const lost = pair.replace("stay Waiting", "enter Waiting");
  const stall = check(t, lost, null, "counterexample").report;
  assert.equal(stall.diagnostics[0].code, "E0807");
  assert.match(stall.diagnostics[0].message, /Deadlock/);
  assert.deepEqual(stall.trace.map(s => s.savedBooleans.value), [false, true]);
  assert.match(check(t, lost, conditions, "counterexample").report.diagnostics[0].message, /Inv_other/);
  const early = pair.replace("stay Waiting(true)", "enter Passed");
  check(t, early); // Automatic progress cannot infer the owner requires both.
  assert.match(check(t, early, conditions, "counterexample").report.diagnostics[0].message, /Inv_both/);
});

test("generated SQLite code handles both orders, resetting the stored bit loses progress", async t => {
  const { file } = check(t, pair);
  const { bindings: { pairMachine: m } } = await compile(gamma, file);
  for (const reverse of [false, true]) for (const reset of [false, true]) {
    const db = database(t);
    db.createInstance(m, "x", {});
    const requests = claim(db, m);
    if (reverse) requests.reverse();
    answer(db, m, requests[0]);
    assert.deepEqual(db.getState("x").state, { tag: "Waiting", value: true });
    if (reset) db.db.exec("UPDATE envelopes SET state_json=json_set(state_json, '$.value', json('false'))");
    answer(db, m, requests[1]);
    assert.equal(db.getState("x").state.tag, reset ? "Waiting" : "Passed");
    assert.deepEqual(claim(db, m), []);
  }
});

test("the path cross-check rejects wrong known bits even with the same control tags and effects", async t => {
  const { probe, out } = check(t, pair);
  for (const [from, to, length, value] of [
    ["enter Waiting(false)", "enter Waiting(true)", 1, true],
    ["stay Waiting(true)", "stay Waiting(false)", 2, false],
  ]) {
    const result = await probe(pair.replace(from, to));
    assert.equal(result.status, "disagreement", result.error);
    assert.equal(result.disagreement.trace.length, length);
    assert.equal(result.disagreement.taken.bits.value, value);
    assert.equal(result.disagreement.replayed, true);
  }
  const graph = join(out, "Control.dot");
  const saved = readFileSync(graph, "utf8");
  assert.match(saved, /bit_value = 0/);
  writeFileSync(graph, saved.replace("bit_value = 0", "bit_value = 3"));
  assert.equal((await probe()).status, "unverified");
});

const relay = `module Relay
version 1
type Active = Bool
type Receipt { odd: Active, other: Bool, unused: Bool }
event { Start Flip Confirm Finish }
states v1 { Opening { known: Bool } Saved(Receipt) Ready(Bool) terminal Sent terminal Held }
machine Relay {
  init() => enter Opening { known: true }
  state Opening(s) {
    ignore Flip
    ignore Confirm
    ignore Finish
    on Start => {
      let next = !s.known
      enter Saved(Receipt { odd: next, other: s.known, unused: false })
    }
  }
  state Saved(s) {
    ignore Start
    ignore Finish
    on Flip => stay Saved(s with { odd: !s.odd })
    on Confirm => {
      let selected = (s.odd || !s.other) && (s.other != false)
      enter Ready(selected)
    }
  }
  state Ready(b) {
    ignore Start
    ignore Flip
    ignore Confirm
    on Finish => { if b { enter Sent } else { enter Held } }
  }
}`;

test("only fields flowing into decisions survive aliases, copies, field changes and renaming", async t => {
  const { report, probe, file } = check(t, relay);
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.deepEqual(report.projection.savedBooleans, {
    field_known: ["Opening"], field_odd: ["Saved"], field_other: ["Saved"], value: ["Ready"],
  });
  const same = await probe();
  assert.equal(same.status, "sampled", same.error);
  check(t, relay, "contract { witness sent: in Sent\n witness held: in Held }");
  const { bindings: { relayMachine: m } } = await compile(gamma, file);
  const db = database(t);
  for (let n = 0; n < 4; ++n) {
    const id = String(n);
    db.createInstance(m, id, {});
    for (const kind of ["Start", ...Array(n).fill("Flip"), "Confirm", "Finish"]) db.dispatchEvent(m, id, { kind });
    assert.equal(db.getState(id).state.tag, n % 2 ? "Sent" : "Held");
  }
});

test("unknown writes may take either path and never silently retain the old value", async t => {
  const input = `module Flag
version 1
event { Set(Bool) Confirm }
states v1 { Open(Bool) terminal Yes terminal No }
machine Flag(start: Bool) {
  init() => enter Open(start)
  state Open(b) {
    on Set(flag) => stay Open(flag)
    on Confirm => { if b { enter Yes } else { enter No } }
  }
}`;
  const policy = "contract { witness yes: in Yes\n witness no: in No }";
  for (const [source, initial] of [[input, null], [input.replace("Open(start)", "Open(false)"), false]]) {
    const { report, probe } = check(t, source);
    assert.ok(report.inputCoverage.openGuards.length > 0);
    assert.equal((await probe()).status, "sampled");
    const [yes, no] = check(t, source, policy).report.witnesses;
    assert.equal(yes.trace[0].savedBooleans.value, initial);
    assert.equal(no.trace[0].savedBooleans.value, initial);
    assert.equal(yes.trace.at(-2).savedBooleans.value, null);
    if (initial === false) assert.equal(yes.trace.at(-2).event, "Set");
  }
});

test("early input replay reads the newly saved bit", async t => {
  const source = `module Deferring
version 1
event { Early Go }
states v1 { Hold(Bool) Ready(Bool) terminal Done terminal Wrong }
machine Deferring {
  init() => enter Hold(false)
  state Hold(b) {
    defer Early
    on Go => enter Ready(!b)
  }
  state Ready(b) {
    ignore Go
    on Early => { if b { enter Done } else { enter Wrong } }
  }
}`;
  const { report, file, probe } = check(t, source);
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.equal((await probe()).status, "sampled");
  const policy = "contract { invariant right: always (!in Wrong) }";
  check(t, source, policy);
  const wrong = source.replace("Ready(!b)", "Ready(b)");
  assert.equal((await probe(wrong)).status, "disagreement");
  assert.match(check(t, wrong, policy, "counterexample").report.diagnostics[0].message, /Inv_right/);
  for (const [text, expected] of [[source, "Done"], [wrong, "Wrong"]]) {
    writeFileSync(file, text);
    const { bindings: { deferringMachine: m } } = await compile(gamma, file);
    const db = database(t);
    db.createInstance(m, "x", {});
    db.dispatchEvent(m, "x", { kind: "Early" });
    db.dispatchEvent(m, "x", { kind: "Go" });
    assert.equal(db.getState("x").state.tag, expected);
  }
});

test("opaque data keeps both branches precisely when it can change the saved decision", async t => {
  const source = `module Mixed
version 1
event { Finish(String) }
states v1 { Open(Bool) terminal Yes terminal No }
machine Mixed {
  init() => enter Open(false)
  state Open(b) {
    on Finish(code) => { if b && code == "ready" { enter Yes } else { enter No } }
  }
}`;
  for (const [op, fixed, impossible] of [["&&", false, "Yes"], ["||", true, "No"]]) {
    const make = b => source.replace("&&", op).replace("Open(false)", "Open(" + b + ")");
    const known = check(t, make(fixed));
    assert.deepEqual(known.report.inputCoverage.openGuards, []);
    assert.equal((await known.probe()).status, "sampled");
    check(t, make(fixed), "contract { invariant consistent: always (!in " + impossible + ") }");
    const possible = check(t, make(!fixed));
    assert.ok(possible.report.inputCoverage.openGuards.length > 0);
    assert.equal((await possible.probe()).status, "sampled");
  }
});

test("public policy history preserves the ordinary graph including the saved bit", t => {
  const source = pair + `
view v1 -> String {
  Waiting(one) => "wait"
  Passed => "pass"
  Failed => "fail"
}
`;
  const policy = `contract {
  invariant both: always (view(v1) == "pass" ==> (seen(Gate.check.a::Ready) && seen(Gate.check.b::Ready)))
}`;
  const { file, out, report } = check(t, source);
  const owner = file + ".policy";
  writeFileSync(owner, policy);
  const p = invoke(out, gamma, ["verify", file, "--policy", owner, "--json", "--out", out + "-policy"]);
  assert.equal(p.status, 0, p.stderr + p.stdout.slice(0, 1400));
  const observed = JSON.parse(p.stdout);
  assert.equal(observed.status, "bounded");
  assert.equal(observed.policyPreservation.status, "preserved");
  assert.equal(observed.policyPreservation.states, report.distinctStates);
  assert.deepEqual(observed.projection.savedBooleans, report.projection.savedBooleans);
});

test("saved fields in the graph retain their Gamma names across TypeScript casing", async t => {
  const app = relay.replaceAll("odd", "has_first").replaceAll("other", "read__other");
  const { report, probe } = check(t, app);
  assert.deepEqual(report.projection.savedBooleans.field_has_first, ["Saved"]);
  assert.deepEqual(report.projection.savedBooleans.field_read__other, ["Saved"]);
  const actual = await probe();
  assert.equal(actual.status, "sampled", JSON.stringify(actual.disagreement));
});

// Expand each unknown input to both concrete values independently. Every
// reachable combination should have precisely the corresponding outcomes.
test("all 54 one-step truth-table cells agree with ordinary Boolean evaluation", async t => {
  const source = `module Table
version 1
type Data { a: Bool, b: Bool }
event { FlipA FlipB SetA(Bool) SetB(Bool) All Either Match Different NotA Same }
states v1 { Open(Data) terminal Yes terminal No }
machine Table {
  init() => enter Open(Data { a: false, b: false })
  state Open(s) {
    on FlipA => stay Open(s with { a: !s.a })
    on FlipB => stay Open(s with { b: !s.b })
    on SetA(f) => stay Open(s with { a: f })
    on SetB(f) => stay Open(s with { b: f })
    on All => if s.a && s.b { enter Yes } else { enter No }
    on Either => if s.a || s.b { enter Yes } else { enter No }
    on Match => if s.a == s.b { enter Yes } else { enter No }
    on Different => if s.a != s.b { enter Yes } else { enter No }
    on NotA => if !s.a { enter Yes } else { enter No }
    on Same => if s.a == s.a { enter Yes } else { enter No }
  }
}`;
  const { out, probe } = check(t, source);
  const limits = { bytesPerFile: 1 << 20, states: 1000, edges: 5000, operations: 1, edgeChecks: 5000 };
  const g = graph(readArchive(out, limits), limits);
  const operations = {
    All: (a, b) => a && b,
    Either: (a, b) => a || b,
    Match: (a, b) => a === b,
    Different: (a, b) => a !== b,
    NotA: a => !a,
    Same: () => true,
  };
  const values = input => input === undefined ? [false, true] : [input];
  const cells = new Set();
  for (const [i, v] of g.vertices.entries()) {
    if (v.tag !== "Open") continue;
    const { field_a: left, field_b: right } = v.bits;
    for (const [name, decide] of Object.entries(operations)) {
      const expected = new Set(), actual = new Set();
      for (const a of values(left)) for (const b of values(right)) expected.add(decide(a, b) ? "Yes" : "No");
      for (const edge of g.outgoing[i].values()) {
        const { event, dst } = g.edges[edge];
        if (event === name) actual.add(g.vertices[dst].tag);
      }
      const cell = JSON.stringify([name, left, right]);
      assert.deepEqual(actual, expected, cell);
      cells.add(cell);
    }
  }
  assert.equal(cells.size, 54);
  assert.equal((await probe()).status, "sampled");
});
