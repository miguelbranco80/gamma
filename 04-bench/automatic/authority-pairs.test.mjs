import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const read = file => readFileSync(resolve(import.meta.dirname, "..", file), "utf8");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-exchanges-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, code) => {
    const file = join(dir, name + ".gamma");
    writeFileSync(file, code);
    return file;
  };
}

function review(file) {
  const p = invoke(import.meta.dirname, gamma, ["review", file, "--json"]);
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, "analyzed", report.error ?? JSON.stringify(report.evidence.current?.diagnostics));
  return report.evidence.currentExecutions.authorityPairs;
}

function example(file) {
  const r = review(file);
  assert.equal(r.status, "sampled", r.error);
  assert.equal(r.tried, r.accepted + r.rejected + r.unavailable);
  assert.ok(r.matched >= 1);
  assert.equal(r.pairs.length, 1);
  assert.ok(r.pairs[0].replayed);
  return r.pairs[0];
}

// Replay the reported inputs in two independent SQLite stores. Each reply
// has to retire an actual claim. Compare the queued bodies with the report.
function claims(machine, pair, writer, Store = SqliteGammaStore) {
  return [pair.before, pair.after].map(({ init, write }) => {
    let now = 0;
    const db = new Store({ dbPath: ":memory:", bootId: "run", nowMs: () => now });
    try {
      if (writer) db.linkWriter(machine, writer, assert.fail);
      const id = init.operation ?? "one";
      db.createInstance(machine, id, init);
      const collect = () => db.claimPendingOutbox(id, now, machine.protocol.command);
      const calls = collect();
      for (const { atMs, event } of pair.events) {
        now = atMs;
        const step = db.dispatchEvent(machine, id, event);
        assert.ok(step.accepted && !step.duplicate);
        calls.push(...collect());
      }
      if (pair.request) {
        const issued = calls.find(c => c.attemptId === pair.request.attemptId);
        assert.equal(issued.kind, pair.request.kind);
        assert.deepEqual(issued.payload, pair.request.payload);
      }
      assert.equal(calls.at(-1).kind, pair.operation);
      assert.equal(calls.at(-1).attemptId, pair.writeAttemptId);
      assert.deepEqual(calls.at(-1).payload, write, "Different queued body");
      return calls.map(c => c.payload);
    } finally { db.close(); }
  });
}

test("the same second request and answer can precede two subjects, even when the first requests differ", async t => {
  const save = fixture(t);
  const original = read("automatic/permits.gamma");
  assert.deepEqual(review(save("first", original)).pairs, []);
  const file = save("second", original.replace("first.grant_id", "second.grant_id"));
  const pair = example(file);
  assert.equal(pair.sourceKind, "reply");
  assert.equal(pair.request.attemptId, 2);
  assert.equal(pair.receivedIn, "Again");
  assert.notDeepEqual(pair.events[0].event.payload, pair.answer);
  assert.deepEqual(pair.alsoChanged, ["Desk.check"]);
  assert.deepEqual(pair.changed.map(c => c.field), ["Desk.pay.subject"]);
  const { dispatchMachine } = (await compile(gamma, file)).bindings;
  const [a, b] = claims(dispatchMachine, pair);
  assert.notDeepEqual(a[0], b[0]);
  assert.deepEqual(a[1], b[1]);
  for (const steps of [a, b]) assert.deepEqual(steps[2], { subject: steps[0].subject, grant: pair.answer.grantId });
});

test("an identical order and reply can precede two net amounts after fixing the earlier gross at 100", async t => {
  const save = fixture(t);
  save("protocol", read("exp4-payments/protocol.gamma"));
  const original = stripped("04-bench/exp4-payments/payout.gamma");
  const fixed = code => code.replace("gross), timeout: 5s) as Authorizing", "100), timeout: 5s) as Authorizing");
  const unchanged = review(save("original", original));
  assert.ok(unchanged.accepted > 1);
  assert.deepEqual(unchanged.pairs, []);
  const file = save("changed", fixed(original));
  const pair = example(file);
  assert.deepEqual(pair.varied, ["gross"]);
  assert.deepEqual(pair.changed.map(c => c.field), ["Bank.post.order.gross", "Bank.post.order.fee", "Bank.post.order.net"]);
  assert.equal(pair.before.init.operation, pair.after.init.operation);
  const { payoutMachine } = (await compile(gamma, file)).bindings;
  const { writerMachine } = (await compile(gamma, save("writer", read("exp4-payments/writer.gamma")))).bindings;
  const [a, b] = claims(payoutMachine, pair, writerMachine);
  assert.deepEqual(a[0], b[0]);
  assert.equal(a[0].order.gross, 100);
  assert.equal(a[1].permit, pair.answer);
  assert.equal(b[1].permit, pair.answer);
  assert.notEqual(a[1].order.net, b[1].order.net);
  const guarded = review(save("guarded", fixed(read("exp4-payments/payout-v2.gamma"))));
  assert.ok(guarded.rejected > 0);
  assert.deepEqual(guarded.pairs, []);
});

test("equal caller input and identical token do not imply equal amounts or identical earlier checks", async t => {
  const save = fixture(t);
  save("approval", read("exp2-payout/approval.gamma"));
  const code = read("exp2-payout/payout.gamma");
  const file = save("payout", code);
  const pair = example(file);
  assert.equal(pair.sourceKind, "caller");
  assert.equal(pair.event, "Approve");
  assert.equal(pair.request, undefined);
  assert.deepEqual(pair.events.at(-1).event.payload, pair.answer);
  assert.deepEqual(pair.alsoChanged, ["Checks.run_budget", "Checks.run_compliance"]);
  assert.deepEqual(pair.changed.map(c => c.field), ["Bank.bank_payout.amount"]);
  const { payoutFlowMachine } = (await compile(gamma, file)).bindings;
  const [a, b] = claims(payoutFlowMachine, pair);
  assert.deepEqual(a[2].token, b[2].token);
  assert.equal(a[2].key, b[2].key);
  assert.notEqual(a[2].amount, b[2].amount);
  for (const [budget, compliance, pay] of [a, b]) {
    assert.equal(pay.amount, budget.amount);
    assert.deepEqual(budget, compliance);
  }
  const scoped = code.replace("a.sig, a.epoch", "a.sig, if amount == a.epoch { a.epoch } else { 0 }");
  const negative = review(save("scoped", scoped));
  assert.ok(negative.accepted && negative.unavailable);
  assert.deepEqual(negative.pairs, []);
});

test("reply guards can prevent a candidate pair that the automatic control graph permits", async t => {
  const save = fixture(t);
  const original = stripped("04-bench/exp2-payout/tests/fixtures/transfer.gamma");
  const file = save("transfer", original);
  const pair = example(file);
  const { transferMachine } = (await compile(gamma, file)).bindings;
  const [a, b] = claims(transferMachine, pair);
  assert.deepEqual(a[0], b[0]);
  assert.notEqual(a[1].cents, b[1].cents);
  const guarded = review(save("guarded", original +
    "\ncontract { enforce fixed on Bank.approve::Approved(sent, grant) => gross == 100 }\n"));
  assert.ok(guarded.rejected);
  assert.deepEqual(guarded.pairs, []);
});

test("an unrelated printing task distinguishes a nested field without any naming convention", async t => {
  const save = fixture(t);
  const code = `module Maps
version 1
type Page { title: String, inset: String }
type Style { shade: String }
external Atlas {
  send readonly preview(sheet: Page, timeout: Duration) -> Ready(Style) | TimedOut
  send print(layout: Page, ink: String, timeout: Duration) -> Done | TimedOut | UncertainCrash
}
states v1 { Draft Printing terminal Finished }
machine Maps(place: String, detail: String) uses Atlas {
  init() => { send Atlas.preview(Page { title: place, inset: "" }, timeout: 1s) enter Draft }
  state Draft {
    on Atlas.preview::Ready(s) => {
      send Atlas.print(Page { title: place, inset: detail }, s.shade, timeout: 1s)
      enter Printing
    }
    on Atlas.preview::TimedOut => enter Finished
  }
  state Printing {
    on Atlas.print::{Done | TimedOut | UncertainCrash} => enter Finished
  }
}`;
  const file = save("maps", code);
  const pair = example(file);
  assert.deepEqual(pair.copies, ["Atlas.print.ink"]);
  assert.deepEqual(pair.changed.map(c => c.field), ["Atlas.print.layout.inset"]);
  const { mapsMachine } = (await compile(gamma, file)).bindings;
  const [a, b] = claims(mapsMachine, pair);
  assert.deepEqual(a[0], b[0]);
  assert.equal(a[1].ink, pair.answer.shade);
  assert.equal(b[1].ink, pair.answer.shade);
  assert.notEqual(a[1].layout.inset, b[1].layout.inset);
  // Alter only the test store, after the generated decision has committed.
  class StaleMap extends SqliteGammaStore {
    dispatchEvent(...args) {
      const result = super.dispatchEvent(...args);
      this.db.exec("UPDATE outbox SET payload_json = json_set(payload_json, '$.layout.inset', 'cached') WHERE kind = 'Atlas.print'");
      return result;
    }
  }
  assert.throws(() => claims(mapsMachine, pair, undefined, StaleMap), /Different queued body/);
  assert.deepEqual(review(save("complete", code.replace('inset: ""', "inset: detail"))).pairs, []);
});

test("a different alarm cannot fire on the old schedule", async t => {
  const save = fixture(t);
  const code = `module Lights
version 1
external Lamp {
  send readonly read(timeout: Duration) -> Colour(String) | TimedOut
  send light(dark: Bool, hue: String, timeout: Duration) -> Lit | TimedOut | UncertainCrash
}
states v1 { Reading Early(String) Late(String) Lighting terminal Finished }
machine Lights(dark: Bool) uses Lamp {
  init() => { send Lamp.read(timeout: 1s) enter Reading }
  state Reading {
    on Lamp.read::Colour(c) => if dark { enter Early(c) } else { enter Late(c) }
    on Lamp.read::TimedOut => enter Finished
  }
  state Early(c) after 1ms => Wake {
    on Wake => { send Lamp.light(dark, c, timeout: 1s) enter Lighting }
  }
  state Late(c) after 4ms => Wake {
    on Wake => { send Lamp.light(dark, c, timeout: 1s) enter Lighting }
  }
  state Lighting {
    on Lamp.light::{Lit | TimedOut | UncertainCrash} => enter Finished
  }
}`;
  const blocked = review(save("later", code));
  assert.ok(blocked.accepted && blocked.unavailable);
  assert.deepEqual(blocked.pairs, []);
  const file = save("both", code.replace("4ms", "1ms"));
  const pair = example(file);
  const { lightsMachine } = (await compile(gamma, file)).bindings;
  const [a, b] = claims(lightsMachine, pair);
  assert.equal(a[1].hue, b[1].hue);
  assert.notEqual(a[1].dark, b[1].dark);
});

test("an unbound worker reports the missing queue explicitly", () => {
  const check = review(resolve(import.meta.dirname, "../exp5-publish/indexer.gamma"));
  assert.equal(check.status, "unverified");
  assert.match(check.error, /worker queue/);
  assert.equal(check.tried, 0);
  assert.deepEqual(check.pairs, []);
});

test("text keeps the distinction between a caller input and a response to an outgoing request", () => {
  const text = file => invoke(import.meta.dirname, gamma, ["review", resolve(import.meta.dirname, "../exp2-payout/" + file)]).stdout;
  const payment = text("payout.gamma");
  assert.match(payment, /same Approve caller input/);
  assert.match(payment, /Other earlier requests differed on/);
  const transfer = text("tests/fixtures/transfer.gamma");
  assert.match(transfer, /same Bank.approve request and Approved reply/);
  assert.match(transfer, /Bank.pay.cents 99 → 1/);
  assert.doesNotMatch(transfer, /Other earlier requests differed on/);
});
