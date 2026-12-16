// Substitute a plausible but incorrect model or change only the executable
// program after export. The path test must catch a disagreement either way.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = stripped("04-bench/exp2-payout/intro/payout.gamma");

function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "main.gamma"), out = join(dir, "graph");
  writeFileSync(input, source);
  const p = invoke(dir, gamma, ["verify", input, "--automatic", "--out", out]);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  return {
    input, out,
    probe: async (implementation = source) => {
      writeFileSync(input, implementation);
      return crosscheck(gamma, input, out);
    },
    alter: fn => {
      const path = join(out, "report.json"), r = JSON.parse(readFileSync(path));
      fn(r);
      writeFileSync(path, JSON.stringify(r));
    },
  };
}

test("an omitted execution path fails even when the supplied graph is internally consistent", async t => {
  const original = `module Receipt
version 1
linear type Job = None | Active(String)
external Log { send add(item: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
event { Submit }
states v1 { Ready { left: Option<Job> } Waiting { left: Option<Job> } }
machine Receipt uses Log {
  init(h: Job) => enter Ready { left: Some(h) }
  state Ready(s) {
    on Submit => match s.left {
      None => stay Ready(s)
      Some(job) => {
        if let None = job { send Log.add("actual", timeout: 1s) }
        enter Waiting { left: Some(job) }
      }
    }
  }
  state Waiting(s) {
    on Submit => stay Waiting(s)
    on Log.add::{Saved | TimedOut | UncertainCrash} => stay Waiting(s)
  }
}`;
  const { input, probe } = setup(t, original.replace('if let None = job { send Log.add("actual", timeout: 1s) }', ''));
  assert.equal((await probe()).status, "sampled");
  const r = await probe(original);
  assert.equal(r.status, "disagreement", r.error);
  assert.equal(r.disagreement.replayed, true);
  assert.deepEqual(r.disagreement.trace.map(t => t.event?.kind ?? t.init.h.tag), ["None", "Submit"]);
  assert.deepEqual(r.disagreement.taken.sends, ["Log.add"]);
  const { bindings: { receiptMachine } } = await compile(gamma, input);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "run", nowMs: () => 0 });
  t.after(() => db.close());
  db.createInstance(receiptMachine, "case", r.disagreement.trace[0].init);
  db.dispatchEvent(receiptMachine, "case", r.disagreement.trace[1].event);
  assert.deepEqual(db.claimPendingOutbox("case", 0, receiptMachine.protocol.command).map(c => c.kind), ["Log.add"]);
});

test("state names can match while the request or its multiplicity disagrees", async t => {
  const { probe, alter } = setup(t, payout);
  const same = await probe();
  assert.equal(same.status, "sampled", same.error);
  assert.ok(same.explored.values >= 2 && same.explored.copies >= 2);
  const changed = await probe(payout.replace("pay(id, cents,", 'pay(id + "!", cents,'));
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.field, "Bank.pay.id");
  assert.ok(changed.disagreement.replayed);
  alter(r => { r.automatic.recipientWrites.methods[0].maxDistinctPayloads = 0; });
  const body = await probe();
  assert.equal(body.status, "disagreement", body.error);
  assert.equal(body.disagreement.distinct, 1);
  alter(r => { r.automatic.requests.find(op => op.operation === "Bank.pay").maxSends = 0; });
  const count = await probe();
  assert.equal(count.status, "disagreement");
  assert.equal(count.disagreement.count, 1);
  assert.equal(count.disagreement.max, 0);
});

test("an incorrect reply origin survives the tag check but fails on the issued value", async t => {
  const source = stripped("04-bench/exp2-payout/tests/fixtures/transfer.gamma");
  const { probe, alter } = setup(t, source);
  assert.equal((await probe()).status, "sampled");
  alter(r => {
    const f = r.requestSources.fields.find(f => f.name === "Bank.pay.proof");
    assert.deepEqual(f.copyFrom, [["input", "Bank.approve::Approved"]]);
    f.copyFrom = [["input", "Bank.approve::Denied"]];
  });
  const changed = await probe();
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.field, "Bank.pay.proof");
  assert.ok(changed.disagreement.replayed);
});

test("type-correct arithmetic can still fail on the first accepted input", async t => {
  const { probe } = setup(t, payout.replace("pay(id, cents,", "pay(id, cents / (cents - cents),"));
  const result = await probe();
  assert.equal(result.status, "failed", result.error);
  assert.equal(result.firstFailure.error, "ArithmeticError");
  assert.equal(result.firstFailure.replayed, true);
  assert.ok(result.firstFailure.trace[0].init.cents > 0);
});

test("an unreadable archive cannot be reported as a successful comparison", async t => {
  const { probe, out } = setup(t, payout);
  writeFileSync(join(out, "Control.dot"), "strict digraph DiskGraph {\n}\n");
  const r = await probe();
  assert.equal(r.status, "unverified");
  assert.match(r.error, /DOT state count/);
});

const paper = stripped("04-bench/auto-holdout/fresh/conference/app.gamma");

test("a second eligible reviewer reaches all three decisions, even a new route missing from the archive", async t => {
  const { probe, input } = setup(t, paper);
  const original = await probe();
  assert.equal(original.status, "sampled", original.error);
  assert.deepEqual(original.terminalCoverage, { reached: ["Declined", "Oral", "Poster", "Withdrawn"], modeledOnly: [] });
  assert.ok(original.explored.combinations.tried > 0);

  const modified = paper.replace("terminal Oral", "terminal Surprise terminal Oral")
    .replace("enter Oral", "enter Surprise").replace('Oral => "Oral"', 'Surprise => "New" Oral => "Oral"');
  const changed = await probe(modified);
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.replayed, true);
  assert.equal(changed.disagreement.taken.state, "Surprise");
  const [start, a, b] = changed.disagreement.trace;
  assert.notEqual(a.event.payload.reviewer, b.event.payload.reviewer);
  assert.ok(a.event.payload.score + b.event.payload.score >= 9);
  const { bindings: { submissionMachine: m } } = await compile(gamma, input);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "paper", nowMs: () => 0 });
  try {
    db.createInstance(m, "a", start.init);
    db.dispatchEvent(m, "a", a.event);
    db.dispatchEvent(m, "a", b.event);
    assert.equal(db.getState("a").state.tag, "Surprise");
  } finally { db.close(); }
});

test("an abstract score can reach a terminal that no sampled score reached", async t => {
  const unlikely = paper.replace("total >= 9", "total >= 999");
  const { probe, input } = setup(t, unlikely);
  const r = await probe();
  assert.equal(r.status, "sampled");
  assert.deepEqual(r.terminalCoverage, { reached: ["Declined", "Poster", "Withdrawn"], modeledOnly: ["Oral"] });
  const cli = invoke(process.cwd(), gamma, ["review", input]);
  assert.match(cli.stdout, /Model includes Oral\. No execution sample finished there/);
});
