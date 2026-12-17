import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { printRecurrence, replayLoop } from "../../compiler/bin/model/recurrence.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const example = name => resolve(import.meta.dirname, "../" + name + ".gamma");
const poll = `module Poll
version 1
external Api { send readonly read(key: String, timeout: Duration) -> Busy | Ready | TimedOut }
states v1 { Waiting(Nat) terminal Done }
machine Poll uses Api {
  init() => { send Api.read("wanted", timeout: 1s) enter Waiting(0) }
  state Waiting(n) {
    on Api.read::Busy => { send Api.read("wanted", timeout: 1s) stay Waiting(n) }
    on Api.read::{Ready | TimedOut} => enter Done
  }
}`;

function graph(file) {
  const result = invoke(dirname(file), gamma, ["verify", file, "--automatic", "--json"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "analyzed");
  assert.ok(report.automatic.conditionalProgress.activeLoopWithBoth);
  return report;
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-repeat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  function trial(text, guide) {
    writeFileSync(file, text);
    return replayLoop(gamma, file, guide ?? graph(file));
  }
  return { dir, file, trial };
}

function repeated(r, ids) {
  assert.equal(r.status, "replayed", r.reason);
  assert.deepEqual(r.boundaries.map(b => b.attemptId), ids);
  assert.deepEqual(r.boundaries.map(b => b.settled), ids.map(id => id - 1));
  assert.equal(new Set(r.boundaries.map(b => b.digest)).size, 1);
  for (const [i, t] of r.trace.slice(r.start + 1).entries()) {
    assert.equal(t.request.attemptId, ids[0] + i);
    assert.equal(t.request.claimGen, 1);
    assert.equal(t.atMs, r.trace[r.start].atMs);
  }
}

test("three boundaries expose fresh work, fixed clock and the actual timeout before the loop", async () => {
  const file = example("exp4-payments/payout-v2");
  const r = await replayLoop(gamma, file, graph(file));
  repeated(r, [3, 5, 7]);
  assert.equal(r.iteration.status,"proved",r.iteration.reason);
  assert.deepEqual(r.trace.map(t => t.event), ["Init", "Approvals.check::Granted", "Bank.post::TimedOut",
    ...Array(4).fill("Bank.lookup::NotFound")]);
  assert.equal(r.trace[r.start].atMs, 5000);
  for (const t of r.trace.slice(r.start + 1)) {
    assert.deepEqual(t.request.payload.order, r.trace[2].request.payload.order);
    assert.equal(t.request.readonly, true);
  }
  const text = [];
  printRecurrence(r, line => text.push(line));
  assert.match(text.join("\n"), /Looking.*3, 5, 7/);
  assert.match(text.join("\n"), /Bank.lookup::NotFound/);
  assert.match(text.join("\n"), /5000 ms/);
});

test("a fresh revision preserves explicit ignores and the review reports the observed repeat", async t => {
  const { file, trial } = setup(t);
  const r = await trial(poll.replace("states v1", "event { Ping } states v1")
    .replace("state Waiting(n) {", "state Waiting(n) { ignore Ping"));
  repeated(r, [1, 3, 5]);
  const p = invoke(dirname(file), gamma, ["review", file, "--json"]);
  const checked = JSON.parse(p.stdout);
  assert.equal(checked.status, "analyzed", p.stderr);
  repeated(checked.evidence.recurrence, [1, 3, 5]);

  // Ignoring the only outstanding reply also leaves a different path
  // with no work. It must still fail even if Busy keeps repeating.
  writeFileSync(file, poll.replace("on Api.read::{Ready | TimedOut}", "ignore Api.read::TimedOut on Api.read::Ready"));
  const failure = invoke(dirname(file), gamma, ["review", file, "--json"]);
  assert.equal(failure.status, 1);
  const report = JSON.parse(failure.stdout);
  assert.equal(report.status, "failed");
  assert.equal(report.evidence.deadlock.status, "replayed");
});

test("a changing private counter, changed command and refused reply are not repeats", async t => {
  const { trial } = setup(t);
  const finite = poll.replace('=> { send Api.read("wanted", timeout: 1s) stay Waiting(n) }',
    '=> if n < 8 { send Api.read("wanted", timeout: 1s) stay Waiting(n + 1) } else { enter Done }');
  const changed = poll.replace('::Busy => { send Api.read("wanted"', '::Busy => { send Api.read("other"');
  const guard = poll + "\ncontract {\n  enforce no_wait on Api.read::Busy(key) => key != key\n}";
  for (const text of [finite, changed, guard]) {
    const r = await trial(text);
    assert.equal(r.status, "unreplayed", r.reason);
    assert.match(r.reason, text === guard ? /Contract no_wait failed/ : /Live data changed/);
  }
  repeated(await trial(finite.replace("n + 1", "0")), [1, 3, 5]);
});

test("alarm generations survive in the comparison even at an identical absolute deadline", async t => {
  const { trial } = setup(t);
  const timer = poll.replace("state Waiting(n) {", "state Waiting(n) after 30ms => Alarm {\n    on Alarm => enter Done");
  const r = await trial(timer.replace("stay Waiting(n)", "enter Waiting(n)"));
  assert.equal(r.status, "unreplayed");
  assert.match(r.reason, /timer identit/);
});

test("a graph is a hint only, never sufficient evidence for losses, ignored or impossible events", async t => {
  const { trial, file } = setup(t);
  writeFileSync(file, poll);
  const report = graph(file);
  assert.equal(await trial(poll, {}), undefined);
  for (const kind of ["TimedOut", "Expired", "UncertainCrash", "Ready", "Bogus"]) {
    const edited = structuredClone(report);
    const progress = edited.automatic.conditionalProgress;
    const event = "Api.read::" + kind;
    progress.adapterEvents.push(event);
    for (const step of progress.activeLoopWithBoth.trace.slice(1)) step.event = event;
    assert.equal((await trial(poll, edited)).status, "unreplayed", kind);
  }
  assert.equal((await trial(poll.replace(/on Api.read::Busy => .*/, "ignore Api.read::Busy"), report)).status,
    "unreplayed");
  const expired = poll.replace("timeout: Duration", "timeout: Duration, safe_until: Instant")
    .replaceAll("timeout: 1s", "timeout: 1s, safe_until: now").replace("Ready |", "Expired | Ready |")
    .replace("{Ready | TimedOut}", "{Ready | Expired | TimedOut}");
  assert.equal((await trial(expired, report)).status, "unreplayed");
});

test("a real assigned caller remains in the queue when the storage evidence differs", async t => {
  const { dir, trial } = setup(t);
  const read = name => readFileSync(example("exp4-payments/" + name), "utf8");
  const writer = read("writer");
  const guide = graph(example("exp4-payments/writer"));
  writeFileSync(join(dir, "protocol.gamma"), read("protocol"));
  assert.match((await trial(writer, guide)).reason, /No matching local peer/);
  writeFileSync(join(dir, "payout.gamma"), read("payout-v2"));
  const r = await trial(writer, guide);
  repeated(r, [2, 4, 6]);
  assert.equal(r.iteration.status,"proved",r.iteration.reason);
  assert.deepEqual(r.iteration.proof.queue.head,r.trace[3].args.head);
  assert.deepEqual(r.programs.map(v => v.enforcements), [5, 2]);
  assert.deepEqual(r.trace.slice(0, r.start + 1).map(t => t.event),
    ["Init", "Approvals.check::Granted", "Bank.post::Posted", "Init", "Storage.write::Submitted"]);
  const item = r.trace[3].args.head;
  assert.equal(r.trace[2].state, "Recording");
  assert.deepEqual(item.payment, r.trace[2].request.payload.order);
  assert.equal(item.posting, r.trace[2].reply.value);
  for (const { request, reply } of r.trace.slice(r.start + 1)) {
    assert.equal(reply.tag, "Confirmed");
    assert.deepEqual(request.payload.item, item);
    assert.ok(reply.value.operation !== item.payment.operation || reply.value.posting !== item.posting);
  }
  // A hypothetical extra rule can disallow this candidate. A matching
  // receipt ends the batch and therefore cannot serve as a witness.
  const guarded = writer.replace("contract {", "contract {\n" +
    "  enforce matched on Storage.watch::Confirmed(id, item, proof) => matches(item, proof)");
  assert.equal((await trial(guarded, guide)).status, "unreplayed");
  const misbound = writer.replaceAll("Storage.watch(batch, s.head", 'Storage.watch("wrong", s.head');
  assert.equal((await trial(misbound, guide)).status, "unreplayed");
  const wrongBatch = writer.replace("Storage.write(batch, head", 'Storage.write("wrong", head');
  assert.equal((await trial(wrongBatch, guide)).status, "unreplayed");

  // The writer's state and pending work can both look right while its
  // caller's private checkpoint was changed by a faulty adapter.
  const owner = SqliteGammaStore.prototype;
  const persist = owner.persistTransitionInTx;
  t.mock.method(owner, "persistTransitionInTx", function (...args) {
    const result = persist.apply(this, args);
    if (args[0] !== "sample") {
      this.db.exec(`UPDATE envelopes SET context_json='{}' WHERE id='sample'`);
    }
    return result;
  });
  const corrupt = await trial(writer, guide);
  assert.equal(corrupt.status, "unverified");
  assert.match(corrupt.reason, /Saved context/);
});

test("a two-state route reaches the same write again with the same revision and edit", async () => {
  const file = example("exp5-publish/indexer");
  const r = await replayLoop(gamma, file, graph(file));
  repeated(r, [1, 3, 5]);
  assert.deepEqual(r.trace.map(t => t.event), ["Init", "Objects.inspect::Present", "Init",
    "Repository.current::Head", "Repository.apply::Moved", "Repository.current::Head", "Repository.apply::Moved"]);
  assert.equal(r.iteration.status,"proved",r.iteration.reason);
  assert.deepEqual(r.iteration.edges.map(e => [e.from,e.to]),[["Reading","Applying"],["Applying","Reading"]]);
  const [read, write, read2, write2] = r.trace.slice(-4);
  assert.deepEqual(write.request.payload, write2.request.payload);
  assert.equal(write.request.readonly, false);
  assert.deepEqual(read.reply, read2.reply);
  assert.equal(write.request.payload.observed, read.reply.value);
  assert.deepEqual(write.request.payload.edit, r.trace[2].args.head);
  assert.equal(write.request.payload.accept, write.request.payload.edit.base === read.reply.value);
});

test("stored fields, generation and deferred event mutations cannot pass on labels alone", async t => {
  const { file, trial } = setup(t);
  writeFileSync(file, poll);
  const report = graph(file);
  const owner = SqliteGammaStore.prototype;
  const original = owner.persistTransitionInTx;
  const changes = [
    `UPDATE envelopes SET state_json='{"tag":"Waiting","value":37}'`,
    `UPDATE envelopes SET next_attempt_id=next_attempt_id+1`,
    `UPDATE outbox SET payload_json='{"key":"other"}' WHERE status='Pending'`,
    `UPDATE outbox SET claim_gen=2 WHERE status='Settled'`,
    `UPDATE outbox SET safe_until_ms=7 WHERE status='Pending'`,
    `INSERT INTO timers(instance_id,name,due_at_ms,status) VALUES('sample','Extra',17,'Active')`,
    `INSERT INTO deferred_inbox(instance_id,event_json) VALUES('sample','{"kind":"Later"}')`,
  ];
  for (const sql of changes) {
    const mock = t.mock.method(owner, "persistTransitionInTx", function (...args) {
      const result = original.apply(this, args);
      this.db.exec(sql);
      return result;
    });
    try {
      const r = await trial(poll, report);
      assert.equal(r.status, "unverified", sql);
      assert.match(r.reason, /disagree|did not settle/);
    } finally { mock.mock.restore(); }
  }
});

test("fresh IDs can change a later branch despite three equal live images", async t => {
  const { trial, file } = setup(t);
  const threshold = poll.replace('=> { send Api.read("wanted", timeout: 1s) stay Waiting(n) }',
    `=> if n == 1 { enter Done } else {
      let nextAttempt = send Api.read("wanted", timeout: 1s)
      if nextAttempt < 6 { stay Waiting(n) } else { stay Waiting(1) }
    }`);
  const hit = await trial(threshold);
  repeated(hit, [1, 3, 5]);
  assert.equal(hit.iteration.status,"open");
  assert.match(hit.iteration.reason,/attempt ID/);
  const text = [];
  printRecurrence(hit, line => text.push(line));
  assert.match(text.join("\n"), /Later IDs/);
  const { bindings: { pollMachine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "later", nowMs: () => 0 });
  t.after(() => store.close());
  const runner = createRunner(pollMachine, store, {
    execEmit: assert.fail, async execSend() { return { tag: "Busy" }; },
  });
  runner.create("sample", {});
  for (let i = 1; i <= 6; i++) {
    assert.equal((await runner.pump("sample")).intentsDispatched, 1);
    const { state } = runner.getState("sample");
    assert.equal(state.tag, i === 6 ? "Done" : "Waiting");
    if (i < 6) assert.equal(state.value, i === 5 ? 1 : 0);
  }
});

test("a stale adapter delivery cannot be mistaken for a newly issued request", async t => {
  const { file, trial } = setup(t);
  writeFileSync(file, poll);
  const report = graph(file);
  const owner = SqliteGammaStore.prototype;
  const claim = owner.claimPendingOutbox;
  t.mock.method(owner, "claimPendingOutbox", function (...args) {
    return claim.apply(this, args).map(row => ({ ...row, attemptId: 1 }));
  });
  const skipped = await trial(poll, report);
  assert.equal(skipped.status, "unverified");
  assert.match(skipped.reason, /Expected one new claim/);
  // Even if the runner misses a stale generation at handoff, the
  // verifier still needs the newly issued attempt at the adapter.
  const bypass = t.mock.method(owner, "checkHandoff", () => true);
  const r = await trial(poll, report);
  assert.equal(r.status, "unverified");
  assert.ok(bypass.mock.callCount() >= 2, "reach the second handoff with the stale attempt");
  assert.match(r.reason, /stale claim/);
});
