// Saving a provider answer and using it later must preserve the relation
// between that input and the saved state, even without an owner contract.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { project } from "../verify-program.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const event = "Office.review::Answer";
const approved = "seen(Office.review::Answer where may_open == true)";
const refused = "seen(Office.review::Answer where may_open == false)";
const source = `module Archive
version 1
type Verdict { may_open: Bool, logged: Bool }
external Office { send readonly review(timeout: Duration) -> Answer(Verdict) | TimedOut }
event { Finish }
states v1 { Waiting Review(Bool) terminal Granted terminal Declined }
machine Archive uses Office {
  init() => {
    send Office.review(timeout: 1s)
    enter Waiting
  }
  state Waiting {
    ignore Finish
    on Office.review::Answer(r) => {
      let row = r
      let ok = row.may_open
      enter Review(ok)
    }
    on Office.review::TimedOut => enter Declined
  }
  state Review(b) {
    on Finish => { if b { enter Granted } else { enter Declined } }
  }
}
view v1 -> String {
  Waiting => "pending"
  Review(b) => "pending"
  Granted => "allowed"
  Declined => "denied"
}`;
const policy = `contract {
  invariant evidence: always (view(v1) == "allowed" ==> ${approved})
  invariant refusal: always (${refused} ==> view(v1) != "allowed")
  witness allowed: ${approved} && view(v1) == "allowed"
  witness denied: ${refused} && view(v1) == "denied"
}`;
const inverted = source.replace("ok = row.", "ok = !row.");

function automatic(t, text) {
  const { dir, verify, build } = project(t);
  const input = join(dir, "sample.gamma"), out = join(dir, "graph");
  writeFileSync(input, text);
  const p = invoke(dir, gamma, ["verify", input, "--automatic", "--json", "--out", out]);
  assert.equal(p.status, 0, p.stderr + p.stdout.slice(0, 1200));
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, "analyzed");
  return { report, verify, build, out, probe: async (candidate = text) => {
    writeFileSync(input, candidate);
    return crosscheck(gamma, input, out);
  } };
}

test("one useful Boolean input, no extra history and one fairness group with or without the owner", async t => {
  const { report, probe, verify } = automatic(t, source);
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.deepEqual(report.projection.replyInputs, { [event]: "may_open" });
  assert.deepEqual(report.projection.replyFlags, {});
  assert.deepEqual(report.projection.savedBooleans, { value: ["Review"] });
  assert.equal(report.weakFairness.length, 1);
  assert.match(report.weakFairness[0], /Answer_0.*Answer_1.*TimedOut/);
  const clean = await probe();
  assert.equal(clean.status, "sampled", clean.error);
  const observed = verify(source, policy, "bounded").report;
  assert.equal(observed.policyPreservation.status, "preserved");
  assert.equal(observed.policyPreservation.states, report.distinctStates);
  assert.equal(observed.policyPreservation.edges, report.inputCoverage.edges);
  assert.equal(observed.policyPreservation.fairnessGroups, 1);
  assert.equal(observed.policyPreservation.splitActions, 0);
  assert.deepEqual(observed.projection.replyFlags, report.projection.replyInputs);
  for (const { name, trace } of observed.witnesses) {
    const bit = name === "Reach_allowed";
    assert.deepEqual(trace[1].replyFlag, { field: "may_open", value: bit });
    assert.deepEqual(trace[1].savedBooleans, { value: bit });
    assert.deepEqual(trace.at(-1).seenFlags, [event + ".may_open=" + bit]);
  }
  const simple = verify(source, 'contract { invariant answered: always (view(v1) == "allowed" ==> seen(Office.review::Answer)) }', "bounded").report;
  assert.deepEqual(simple.projection.replyFlags, {});
  assert.equal(simple.policyPreservation.status, "preserved");
});

function outcome(machine, mayOpen, logged, overwrite) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  try {
    db.createInstance(machine, "a", {});
    const [request] = db.claimPendingOutbox("a", 0, machine.protocol.command);
    const { attemptId, claimGen } = request;
    db.dispatchEvent(machine, "a", { kind: event, attemptId, claimGen, payload: { mayOpen, logged } });
    if (overwrite) db.db.exec("UPDATE envelopes SET state_json=json_set(state_json, '$.value', json('false'))");
    const saved = db.getState("a").state.value;
    db.dispatchEvent(machine, "a", { kind: "Finish" });
    return [saved, db.getState("a").state.tag];
  } finally { db.close(); }
}

test("opposite bit, same reachable states and effect counts, different outcomes in generated SQLite code", async t => {
  const { report, verify, build, probe } = automatic(t, source);
  const mutant = automatic(t, inverted);
  assert.equal(mutant.report.distinctStates, report.distinctStates);
  assert.equal(mutant.report.inputCoverage.edges, report.inputCoverage.edges);
  // Each machine agrees with its own model. The original input relation
  // and the policy each distinguish a swap of the two Boolean outcomes.
  assert.equal((await mutant.probe()).status, "sampled");
  const result = await probe(inverted);
  assert.equal(result.status, "disagreement", result.error);
  assert.equal(result.disagreement.replayed, true);
  const { taken } = result.disagreement;
  assert.equal(taken.event, event);
  assert.equal(taken.replyBits.field_mayOpen, !taken.bits.value);
  verify(source, policy, "bounded");
  const good = (await build()).archiveMachine;
  const failure = verify(inverted, policy, "counterexample").report;
  assert.equal(failure.diagnostics[0].code, "E0807");
  const bad = (await build()).archiveMachine;
  for (const mayOpen of [true, false]) for (const logged of [true, false]) {
    assert.deepEqual(outcome(good, mayOpen, logged), [mayOpen, mayOpen ? "Granted" : "Declined"]);
    assert.deepEqual(outcome(bad, mayOpen, logged), [!mayOpen, mayOpen ? "Declined" : "Granted"]);
  }
  assert.deepEqual(outcome(good, true, false, true), [false, "Declined"]);
});

test("whole-record copy, named aliases, with updates and grouped replies carry each input separately", async t => {
  const grouped = source.replace("external Office", "type Entry = Verdict\nexternal Office")
    .replace("Answer(Verdict)", "Answer(Verdict) | Other(Verdict)")
    .replace("Review(Bool)", "Review(Entry)")
    .replace("Answer(r) =>", "Answer(r) | Office.review::Other(r) =>")
    .replace("enter Review(ok)", "enter Review(row with { logged: false })")
    .replace("if b", "if b.may_open");
  const { report, probe } = automatic(t, grouped);
  assert.deepEqual(report.projection.replyInputs, { [event]: "may_open", "Office.review::Other": "may_open" });
  assert.deepEqual(report.projection.savedBooleans, { field_may_open: ["Review"] });
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.equal(report.weakFairness.length, 1);
  const checked = await probe();
  assert.equal(checked.status, "sampled", checked.error);
});

test("a local projection keeps its source field and only one field enters history", t => {
  const both = source.replace("ok = row.may_open", "ok = row.may_open && row.logged");
  const helper = source.replace("external Office", "fn allowed(v: Verdict) -> Bool { v.may_open }\nexternal Office")
    .replace("ok = row.may_open", "ok = allowed(row)");
  const opaque = helper.replace("fn allowed", 'fn label(v: Verdict) -> String { if v.may_open { "yes" } else { "no" } }\nfn allowed')
    .replace("{ v.may_open }", '{ label(v) == "yes" }');
  for (const text of [both, helper, opaque]) {
    const { report, verify } = automatic(t, text);
    const expected = text === both ? ["logged", "may_open"] : "may_open";
    assert.deepEqual(report.projection.replyInputs, text === opaque ? {} : { [event]: expected });
    assert.equal(report.inputCoverage.openGuards.length > 0, text === opaque);
    verify(text + "\ncontract { witness granted: in Granted\n witness denied: in Declined }", null, "bounded");
  }
  const { verify } = project(t);
  const unrelated = "seen(Office.review::Answer where logged == true)";
  const extra = "contract { invariant logged: always (" + unrelated + " ==> seen(Office.review::Answer)) }";
  const extended = verify(source, extra, "bounded").report;
  assert.equal(extended.policyPreservation.status, "preserved");
  assert.equal(extended.policyPreservation.splitActions, 2);
  assert.deepEqual(extended.projection.replyInputs, { [event]: ["logged", "may_open"] });
  assert.deepEqual(extended.projection.replyFlags, { [event]: "logged" });
  const twice = verify(source, policy.replace("contract {", "contract { witness recorded: " + unrelated), "unverified").report;
  assert.equal(twice.diagnostics[0].code, "E0824");
});

test("a malformed or missing input label cannot validate a sampled executable", async t => {
  const { out, probe } = automatic(t, source);
  const file = join(out, "Archive.tla");
  const text = readFileSync(file, "utf8");
  for (const replacement of ["", "Reply input logged = true", "Reply input may_open = false"]) {
    writeFileSync(file, text.replace("Reply input may_open = true", replacement));
    const r = await probe();
    assert.equal(r.status, "unverified");
    assert.match(r.error, /input/);
  }
  writeFileSync(file, text);
  const path = join(out, "report.json");
  const report = JSON.parse(readFileSync(path));
  report.projection.replyInputs["Office.review::Unused"] = "may_open";
  writeFileSync(path, JSON.stringify(report));
  assert.match((await probe()).error, /unused reply input/);
});

test("two in-flight reads of the same method use independent Boolean answers", async t => {
  const pair = `module Pair
version 1
type Verdict { may_open: Bool }
external Office { send readonly review(timeout: Duration) -> Answer(Verdict) | TimedOut }
states v1 { Checking { first: Bool, ok: Bool } terminal Granted terminal Declined }
machine Pair uses Office {
  init() => {
    send Office.review(timeout: 1s)
    send Office.review(timeout: 1s)
    enter Checking { first: false, ok: false }
  }
  state Checking(s) {
    on Office.review::Answer(r) => {
      if s.first {
        if s.ok && r.may_open { enter Granted } else { enter Declined }
      } else {
        stay Checking { first: true, ok: r.may_open }
      }
    }
    on Office.review::TimedOut => enter Declined
  }
}
view v1 -> String {
  Checking(s) => "waiting"
  Granted => "allowed"
  Declined => "denied"
}`;
  const { report, verify, build, probe } = automatic(t, pair);
  assert.deepEqual(report.projection.replyInputs, { [event]: "may_open" });
  assert.deepEqual(report.inputCoverage.openGuards, []);
  const result = await probe();
  assert.equal(result.status, "sampled", result.error);
  const rules = policy.replace("witness allowed:", "witness mixed: " + approved + " && " + refused + "\n  witness allowed:");
  const observed = verify(pair, rules, "bounded").report;
  assert.equal(observed.policyPreservation.status, "preserved");
  const path = observed.witnesses.find(w => w.name === "Reach_mixed").trace;
  assert.deepEqual(path.at(-1).seenFlags, [event + ".may_open=false", event + ".may_open=true"]);
  assert.equal(path.at(-1).state, "Declined");

  const { pairMachine: m } = await build();
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
  t.after(() => db.close());
  for (const left of [true, false]) for (const right of [true, false]) for (const reverse of [true, false]) {
    const id = [left, right, reverse].join("-");
    db.createInstance(m, id, {});
    const requests = db.claimPendingOutbox(id, 0, m.protocol.command);
    assert.equal(requests.length, 2);
    for (const i of reverse ? [1, 0] : [0, 1]) {
      const { attemptId, claimGen } = requests[i];
      db.dispatchEvent(m, id, { kind: event, attemptId, claimGen, payload: { mayOpen: [left, right][i] } });
    }
    assert.equal(db.getState(id).state.tag, left && right ? "Granted" : "Declined");
  }
});

test("a model stop that needs a specific reply field replays with the generated field spelling", t => {
  const { dir } = project(t);
  const file = join(dir, "stop.gamma");
  writeFileSync(file, source.replace("Review(Bool) terminal", "Review(Bool) Stopped terminal")
    .replace("state Review(b)", "state Stopped { ignore Finish }\n  state Review(b)")
    .replace("if b { enter Granted }", "if b { enter Stopped }")
    .replace('Waiting => "pending"', 'Stopped => "pending" Waiting => "pending"'));
  const invocation = invoke(dir, gamma, ["review", file, "--json"]);
  const { status, evidence } = JSON.parse(invocation.stdout);
  assert.equal(status, "failed");
  assert.equal(evidence.deadlock.status, "replayed");
  assert.deepEqual(evidence.current.trace[1].replyFlag, { field: "may_open", value: true });
  assert.equal(evidence.deadlock.trace[1].input.event.payload.mayOpen, true);
  assert.equal(evidence.deadlock.final.state, "Stopped");
});
