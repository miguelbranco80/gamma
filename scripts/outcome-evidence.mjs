// Review the promise separately from the program. Recompute each audit
// from the recipient database and the caller observations saved by the run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tlcSummary } from "../compiler/tlc.mjs";
import { audit } from "../04-bench/exp8-outcomes/audit.mjs";
import { attempts, examples } from "../04-bench/exp8-outcomes/cases.mjs";
import { inputs } from "../04-bench/exp8-outcomes/frames.mjs";
import { subjects } from "../04-bench/exp8-outcomes/programs.mjs";

const app = resolve(import.meta.dirname, "../04-bench/exp8-outcomes");
const read = (...parts) => readFileSync(join(...parts), "utf8");
const json = (...parts) => JSON.parse(read(...parts));
const digest = text => createHash("sha256").update(text).digest("hex");
const pins = {
  "Outcome.tla.in": "613e68ca435baaa4a75d5f6fb6f2f7548ee4a808ea60cf69e68a6ee92a81c543",
  "audit.mjs": "c5e8508ebfdc0ec05e06075d9df48c27d8a9c1029b19de5f515bbef0b1a1ef23",
  "payment.gamma.in": "3dfd02c53485c14f7b4df52e6eab55ff3aacd1b9730de4fbb37850811c264354",
  "Recipient.lean.in": "887e8d00d90263fbf0ad49ad6a6eb70ee4b4ba2474774db3653d913f0c06fcca",
  "cases.mjs": "2a22ac0ffc470a630540990db92dd50dda69fafcb781842fc8cf05a15408015f",
  "one-payment.policy": "9b9d65805b587b9c583945e2179e0613ef44df27e8827ff84e291239a3f788c0",
  "../exp2-payout/intro/payout.policy": "275d0acafaf9f7702ab3a594aeaf6497f170ce351df472668e1f933bdd57b3b1",
  "../exp7-pi/proposal.policy": "bbac3d23552b1403c0d6f89c64172774798f14703bb5164bf6ca9b2faed6eb44",
};

function decisions(dir) {
  const results = json(dir, "results.json");
  const policies = { intro: "../exp2-payout/intro/payout.policy", once: "one-payment.policy", pi: "../exp7-pi/proposal.policy" };
  const failures = {
    "repeatFinish/pi": ["Inv_no_replay", "Tools.finish::UncertainCrash"],
    "retry/intro": ["Inv_no_blind_retry", "Bank.pay::UncertainCrash"],
    "repeatPosted/once": ["Inv_no_second_payment", "Bank.pay::Posted"],
  };
  assert.deepEqual(Object.keys(results).sort(), Object.keys(subjects).sort());
  const promises = {
    intro: ["Inv_no_blind_retry", "Reach_recovered"],
    pi: ["Inv_approved", "Inv_delay_fired", "Inv_has_receipt", "Inv_no_replay", "Live_settles", "Reach_available", "Reach_recovered"],
    once: ["Inv_no_second_payment", "Reach_paid", "Reach_recovered"],
  };
  let models = 0;
  for (const [name, { models: checks }] of Object.entries(results)) {
    assert.equal(read(dir, name, "main.gamma"), subjects[name]);
    const expected = ["repeatFinish", "proposal"].includes(name) ? ["pi"] :
      ["guarded", "repeatPosted"].includes(name) ? ["intro", "once"] : ["intro"];
    assert.deepEqual(checks.map(m => m.policy), expected);
    for (const m of checks) {
      const sub = join(dir, name, m.policy);
      const r = json(sub, "report.json");
      assert.equal(digest(read(sub, "owner.policy")), pins[policies[m.policy]]);
      assert.equal(r.policy, m.policy + ".policy");
      assert.deepEqual([...r.claims, ...r.witnesses].map(c => c.name).sort(), promises[m.policy]);
      assert.ok(r.distinctStates > 0 && r.distinctStates === m.states);
      assert.deepEqual(r.runtimeOnly.map(c => [c.name, c.target]), m.controls);
      assert.deepEqual(r.trace.map(t => t.event), m.trace);
      const failure = failures[name + "/" + m.policy];
      const log = read(sub, "tlc.log");
      assert.deepEqual(tlcSummary(log, 0), { states: r.distinctStates, success: !failure });
      const config = read(sub, m.policy === "pi" ? "Proposal.cfg" : "Payout.cfg").split("\n");
      for (const c of r.claims)
        assert.ok(config.includes((c.name.startsWith("Live_") ? "PROPERTY " : "INVARIANT ") + c.name));
      if (failure) {
        assert.equal(r.status, "counterexample");
        assert.ok(log.includes("Error: Invariant " + failure[0] + " is violated."));
        assert.deepEqual([m.result, m.trace.at(-1)], failure);
        assert.ok(r.claims.some(c => c.name === m.result && c.status === "violated" && c.file === r.policy));
      } else {
        assert.equal(r.status, "bounded");
        assert.equal(m.result, "bounded");
        assert.ok(r.claims.length && r.claims.every(c => c.status === "bounded"));
        for (const w of r.witnesses) {
          assert.ok(w.status === "reached" && w.trace.length);
          assert.ok(read(sub, w.name + ".log").includes("Invariant Never_" + w.name + " is violated."));
        }
      }
      models++;
    }
  }
  assert.equal(models, 12);
  assert.deepEqual(results.wrongId.client.sends, [["pay", "other", 4200]]);
  for (const name of ["wrongGuarded", "wrongAmount"]) {
    assert.deepEqual(results[name].client.sends, []);
    assert.equal(results[name].client.tag, null);
    assert.match(results[name].client.failed, /^Contract original_payment failed on Bank.pay /);
  }
  assert.equal(results.wrongLookup.client.tag, "Paying");
  assert.deepEqual(results.wrongLookup.client.sends, [["pay", "case-1", 4200]]);
  assert.match(results.wrongLookup.client.failed, /^Contract original_lookup failed on Bank.lookup /);
  assert.deepEqual(results.wrongGuarded.models[0].controls,
    [["original_payment", "Bank.pay"], ["original_lookup", "Bank.lookup"]]);
  return models;
}

function recipientModel(dir) {
  const runs = json(dir, "results.json");
  const targets = {
    "payout/plain": "bounded", "proposal/plain": "bounded", "fixedFirst/plain": "bounded",
    "retry/keyed": "bounded", "repeatFinish/keyed": "bounded",
    "wrongId/plain": "Authorized", "payout/rewrite": "Authorized", "fixedNext/plain": "Authorized",
    "wrongReceipt/plain": "Honest", "payout/fiction": "Honest",
    "repeatFinish/plain": "Once", "retry/plain": "Once", "repeatPosted/plain": "Once",
    "payout/twice": "Once", "proposal/twice": "Once",
  };
  const required = new Map(Object.entries(targets));
  for (const [key, goal] of Object.entries(targets)) {
    if (goal === "bounded") required.set(key + "-NoRecovery", "NoRecovery");
    if (["payout/plain", "proposal/plain"].includes(key)) required.set(key + "-NoLateReview", "NoLateReview");
  }
  assert.deepEqual(read(dir, "fixedFirst", "main.gamma"), read(dir, "fixedNext", "main.gamma"));
  for (const { subject, behavior, file, states, result, actions } of runs) {
    const key = subject + "/" + file;
    assert.ok(required.has(key) && required.get(key) === result, key);
    required.delete(key);
    const witness = result.startsWith("No");
    assert.equal(file, witness ? behavior + "-" + result : behavior);
    const sub = join(dir, subject);
    const pi = ["proposal", "repeatFinish"].includes(subject);
    const frames = json(sub, "frames.json");
    assert.equal(read(sub, "Outcome.tla"), read(app, "Outcome.tla.in").replace("@INPUTS@",
      inputs(frames, pi, subject === "fixedNext" ? "case-2" : "case-1")));
    const config = ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE", "CONSTANT Behavior = " + JSON.stringify(behavior),
      ...(witness ? [result] : ["Once", "Authorized", "Honest"]).map(p => "INVARIANT " + p)];
    assert.equal(read(sub, file + ".cfg"), config.join("\n") + "\n");
    const log = read(sub, file + ".log");
    assert.deepEqual(tlcSummary(log, 0), { states, success: result === "bounded" });
    if (result !== "bounded") {
      assert.ok(states > 0 && log.includes("Invariant " + result + " is violated."));
      assert.deepEqual(actions, [...log.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1]));
      assert.ok(actions.length > 1);
      if (result === "NoLateReview") assert.equal(actions.at(-1), "ArriveLate");
    }
  }
  assert.equal(required.size, 0);
  return runs.length;
}

const expected = {
  matched: ["original", "recovered", "pair", "pi-original", "keyed-retry", "keyed-pi", "keyed-jobs"],
  inconclusive: ["unknown"],
  "wrong-id": ["wrong-id", "wrong-and-lost", "admission", "adapter", "swap"],
  "duplicate-commit": ["retry", "posted", "duplicate", "two-jobs", "pi-repeat", "pi-recipient"],
  "wrong-receipt": ["sibling"], "wrong-amount": ["fee"], "wrong-text": ["pi-text"], "missing-commit": ["fiction"],
};

// Inputs are set independently of the saved order file. Require one
// answer per caller, even when two callers shared the same authorization.
function checkInputs(name, sub, evidence) {
  const a = { operation: "approval-A", body: { id: "case-1", cents: 4200 } };
  const b = { operation: "approval-B", body: { id: "case-2", cents: 4200 } };
  const pi = { operation: "approval-P", body: { id: "case-7", text: "after:ONE,TWO" } };
  const orders = name.startsWith("pi-") || name === "keyed-pi" ? [pi] :
    ["pair", "swap", "sibling"].includes(name) ? [a, b] : [a];
  assert.deepEqual(evidence.orders, orders);
  assert.deepEqual(json(sub, "orders.json"), orders);
  const callers = ["keyed-jobs", "two-jobs"].includes(name) ? [a, a] : orders;
  assert.deepEqual(evidence.outcomes.map(r => r.operation).sort(), callers.map(r => r.operation));
  if (name === "pair" || name === "swap") {
    const unlinked = structuredClone(evidence);
    for (const row of unlinked.statement.entries) row.operation = null;
    assert.deepEqual(json(sub, "unlinked.json"), unlinked);
    assert.deepEqual(json(sub, "statement-only.json"), { ...unlinked, outcomes: [] });
  }
}

function histories(dir) {
  const results = json(dir, "results.json");
  assert.deepEqual(Object.keys(results).sort(), Object.values(expected).flat().sort());
  let kills = 0;
  for (const [rule, names] of Object.entries(expected)) for (const name of names) {
    const sub = join(dir, name);
    const { subject, sent, commits, cut, status, gaps, problems } = results[name];
    assert.ok(Object.hasOwn(subjects, subject));
    assert.equal(read(dir, "builds", subject, "main.gamma"), subjects[subject]);
    const evidence = json(sub, "evidence.json");
    checkInputs(name, sub, evidence);
    const db = new DatabaseSync(join(sub, "recipient.sqlite"), { readOnly: true });
    try {
      const entries = db.prepare("SELECT rowid AS seq, operation, body FROM entries ORDER BY rowid").all()
        .map(r => ({ operation: r.operation, body: JSON.parse(r.body), receipt: "receipt-" + r.seq }));
      assert.deepEqual(evidence.statement, { complete: true, entries });
      const calls = db.prepare("SELECT * FROM calls ORDER BY rowid").all().map(r => ({ ...r, body: JSON.parse(r.body) }));
      assert.deepEqual(calls, json(sub, "calls.json"));
      assert.equal(entries.length, commits);
      assert.equal(calls.filter(c => c.method === "write").length, sent);
      if (cut) {
        const before = json(sub, "at-crash.json");
        assert.deepEqual(before.calls, calls.slice(0, 1));
        assert.deepEqual(before.entries, entries.slice(0, cut === "after" ? 1 : 0));
        kills++;
      }
    } finally { db.close(); }
    const verdict = audit(evidence);
    assert.deepEqual(verdict, json(sub, "verdict.json"));
    assert.deepEqual(verdict, { status, gaps, problems });
    if (rule === "matched" || rule === "inconclusive") assert.equal(status, rule);
    else {
      assert.equal(status, "violated");
      assert.deepEqual(problems.map(p => p[0]), name === "swap" ? [rule, rule] : [rule]);
    }
  }
  assert.equal(kills, 8);
  for (const [name, sent, committed] of [
    ["duplicate", 1, 2], ["pi-recipient", 1, 2], ["pi-repeat", 2, 2],
    ["keyed-pi", 2, 1], ["keyed-retry", 2, 1], ["keyed-jobs", 2, 1],
  ]) assert.deepEqual([results[name].sent, results[name].commits], [sent, committed]);
  assert.equal(read(dir, "pair", "statement-only.json"), read(dir, "swap", "statement-only.json"));
  assert.equal(audit(json(dir, "pair", "statement-only.json")).status, "inconclusive");
  assert.deepEqual(audit(json(dir, "swap", "unlinked.json")).problems.map(p => p[0]), ["receipt-conflict", "receipt-conflict"]);
  return { outcomeCases: Object.keys(results).length, kills, violations: Object.values(results).filter(r => r.status === "violated").length };
}

function proof(dir) {
  const report = json(dir, "report.json");
  assert.match(report.version, /version 4\.22\.0\b/);
  assert.equal(read(dir, "main.gamma"), subjects.guarded);
  const cases = json(dir, "cases.json");
  const stale = json(dir, "stale.json");
  assert.deepEqual([cases.length, stale.length], [259, 36]);
  assert.deepEqual([report.histories, report.stale], [cases.length, stale.length]);
  assert.deepEqual(cases.map(c => c.requests), [...attempts()]);
  assert.equal(read(dir, "Recipient.lean"), read(dir, "Predicate.lean") + "\n" +
    read(app, "Recipient.lean.in") + examples(cases, stale));
  assert.deepEqual(report.proofs.map(p => p.goal), ["payment_exact", "wrong_context", "authorized", "outcome"]);
  assert.deepEqual(report.controls.map(p => p.goal), ["wrong_id", "double_write"]);
  const lines = ["Recipient", "Weak", "Replay"].flatMap(name => read(dir, name + ".log").trim().split("\n"));
  assert.deepEqual(lines, [...report.proofs, ...report.controls].map(({ goal, axioms }) => {
    assert.ok(axioms.every(a => ["propext", "Quot.sound"].includes(a)));
    return "'" + goal + "' " + (axioms.length ? "depends on axioms: [" + axioms.join(", ") + "]" : "does not depend on any axioms");
  }));
  return { comparisons: cases.length, stale: stale.length };
}

export function outcomeEvidence(dir) {
  for (const [path, pin] of Object.entries(pins)) assert.equal(digest(read(app, path)), pin, "Review " + path);
  return { models: decisions(join(dir, "decisions")), recipientRuns: recipientModel(join(dir, "model")),
    ...histories(join(dir, "histories")), ...proof(join(dir, "proof")) };
}
