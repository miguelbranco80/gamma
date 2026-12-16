// Node 24, npm ci, npm run build:compiler, a host supporting SIGKILL.
// node --test 04-bench/automatic/batch-recovery.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { batchRecovery } from "../../compiler/bin/model/batch-recovery.mjs";
import { load } from "../../compiler/bin/model/recovery.mjs";
import { corpus, invoke, stripped } from "./bare.mjs";
import { fixture, gamma } from "./recovery-fixture.mjs";

// Select exactly the two programs used by the ordinary recovery search.
async function selected(file) {
  const p = await load(gamma, file);
  return { status: "sampled", local: p.local, compiled: p.digest };
}

for (const bare of [false, true]) test("two overlapping callers and six kills, " +
    (bare ? "stripped sources only" : "all guards enabled"), async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-local-pair-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = bare ? join(dir, "bare") : resolve(import.meta.dirname, "../..");
  if (bare) corpus(root);
  for (const file of ["exp4-payments/payout", "exp4-payments/writer", "exp5-publish/indexer"]) {
    const baseline = await selected(join(root, "04-bench", file + ".gamma"));
    const sample = structuredClone(baseline);
    const r = await batchRecovery(gamma, sample);
    assert.deepEqual(sample, baseline);
    assert.equal(r.status, "sampled", r.error);
    assert.equal(r.cases.length, 6);
    assert.equal(r.tickets.length, 2);
    const payment = file.includes("payments");
    assert.equal(r.overlap, payment ? 2 : 1);
    const [first, second] = r.tickets;
    assert.equal(r.writeGap, undefined);
    assert.deepEqual(r.tickets.map(c => c.writerWrites), payment ? [[1], [1]] : [[2], [5]]);
    assert.notEqual(first.id, second.id);
    assert.equal(first.wait.attemptId, second.wait.attemptId);
    assert.notDeepEqual(first.wait.subject, second.wait.subject);
    assert.notDeepEqual(first.answer, second.answer);
    assert.notDeepEqual(first.state, second.state);
    assert.deepEqual(r.routes.map(c => c.callers), payment ?
      [[first.id, second.id], [first.id], [second.id]] :
      [[first.id], [first.id], [first.id], [second.id], [second.id], [second.id]]);
    for (const [slot, ticket] of r.tickets.entries()) {
      const { id, args, wait, answer, claim, state } = ticket;
      assert.equal(id, args.operation);
      assert.equal(claim.instanceId, r.batch);
      assert.equal(claim.kind, payment ? "Storage.watch" : "Repository.find");
      assert.equal(claim.attemptId, payment ? 2 + slot : 3 + 3 * slot);
      assert.equal(claim.timeoutMs, 5000);
      const mine = r.trace.filter(s => s.instanceId === id);
      assert.deepEqual(mine.map(s => s.event), payment ?
        ["Init", "Approvals.check::Granted", "Bank.post::Posted", "Ledger.record::Recorded"] :
        ["Init", "Objects.inspect::Present", "Catalog.publish::Decided"]);
      if (payment) {
        const fee = Math.trunc(args.gross / 100);
        const item = { payment: { ...args, fee, net: args.gross - fee }, posting: mine[2].answer };
        assert.deepEqual(wait.subject, item);
        assert.deepEqual(claim.payload, { batch: r.batch, item });
        assert.equal(answer.operation, id);
        assert.equal(answer.posting, item.posting);
        assert.deepEqual(state.value, { tag: "Paid", value: answer });
      } else {
        const edit = { ...args, blob: mine[1].answer };
        assert.deepEqual(wait.subject, edit);
        assert.deepEqual(claim.payload, { edit });
        assert.deepEqual(answer.change, edit);
        assert.deepEqual(state.value, { tag: answer.accepted ? "Published" : "Conflict", value: answer.revision });
      }
      const cuts = r.cases.filter(c => c.slot === slot);
      assert(cuts.every(c => c.caller === id && c.attemptId === claim.attemptId && c.staleRejected));
      assert.deepEqual(cuts.map(c => [c.cut, c.answered, c.generation]),
        [["verifying", slot, 2], ["resuming", slot, 2], ["committed", slot + 1, 1]]);
      assert.deepEqual(cuts.map(c => c.read), ["Dispatched", "Dispatched", "Settled"]);
      for (const c of cuts) assert.deepEqual(c.versions, [0, 1].map(i => (payment ? 3 : 2) + Number(i < c.answered)));
      const [before, nested, after] = cuts;
      assert.equal(before.reopened, nested.reopened);
      assert.equal(after.staged, after.reopened);
      assert.equal(new Set([before.reopened, before.staged, nested.staged, after.staged]).size, 4);
    }
    if (payment) {
      const writes = r.trace.flatMap(s => s.issued ?? []).filter(c => c.kind === "Storage.write");
      assert.deepEqual(writes.map(c => c.payload), [{ batch: r.batch, head: first.wait.subject,
        tail: { tag: "Some", value: second.wait.subject } }]);
    }
  }
});

function local(t) {
  const source = name => stripped("04-bench/exp4-payments/" + name + ".gamma");
  const app = fixture(t, source("payout"));
  for (const name of ["protocol", "writer"]) writeFileSync(join(app.dir, name + ".gamma"), source(name));
  return { ...app, source };
}

test("refuse a stale pair or a Writer whose second read still asks about the first caller", async t => {
  const { dir, source } = local(t);
  const file = join(dir, "app.gamma"), old = await selected(file);
  assert.equal(await batchRecovery(gamma, {}), undefined);
  writeFileSync(join(dir, "writer.gamma"), source("writer").replace(
    "send Storage.watch(batch, next,", "send Storage.watch(batch, s.head,"));
  const stale = await batchRecovery(gamma, old);
  assert.equal(stale.status, "unverified");
  assert.match(stale.error, /participants differ/);
  const mismatch = await batchRecovery(gamma, await selected(file));
  assert.equal(mismatch.status, "unverified");
  assert.equal(mismatch.cases.length, 0);
  assert.match(mismatch.error, /Cannot attribute Storage.watch/);
  assert.equal(mismatch.observed.caller, mismatch.observed.outstanding.payment.operation);
  assert.notDeepEqual(mismatch.observed.outstanding, mismatch.observed.other);
  assert.deepEqual(mismatch.observed.claim.payload.item, mismatch.observed.other);
  assert.equal(mismatch.observed.slot, 1);
  assert.equal(mismatch.observed.carriesSubject, false);
  assert.equal(mismatch.observed.carriesOther, true);
});

test("a second receipt can be simulated with no Writer write carrying the second subject", async t => {
  const { dir, source } = local(t);
  const omit = text => text.replace("Storage.write(batch, head, tail,", "Storage.write(batch, head, None,");
  writeFileSync(join(dir, "writer.gamma"), omit(source("writer")));
  const r = await batchRecovery(gamma, await selected(join(dir, "app.gamma")));
  assert.equal(r.status, "sampled", r.error);
  assert.equal(r.cases.length, 6);
  const [a, b] = r.tickets;
  assert.equal(r.writeGap.caller, b.id);
  assert.deepEqual(a.writerWrites, [1]);
  assert.deepEqual(b.writerWrites, []);
  assert.equal(r.trace.find(s => s.instanceId === r.batch).issued[0].payload.tail.tag, "None");
  assert.equal(b.state.value.value.operation, b.id);
  // The shipped Writer explicitly requires the entire assigned prefix.
  const guarded = readFileSync(resolve(import.meta.dirname, "../exp4-payments/writer.gamma"), "utf8");
  writeFileSync(join(dir, "writer.gamma"), omit(guarded));
  const blocked = await batchRecovery(gamma, await selected(join(dir, "app.gamma")));
  assert.equal(blocked.status, "unverified");
  assert.match(blocked.error, /queued_batch/);
  assert.deepEqual(blocked.cases, []);
});

test("leave timers and a read already at its cutoff outside the batch sample", async t => {
  const { dir, source } = local(t);
  const writer = source("writer");
  for (const app of [
    writer.replace("state Watching(s) {", "state Watching(s) after 1ms => Alarm {\n    on Alarm => stay Watching(s)"),
    writer.replace("item: Entry, timeout: Duration)", "item: Entry, timeout: Duration, safe_until: Instant)")
      .replace("Confirmed(Evidence) | TimedOut", "Confirmed(Evidence) | TimedOut | Expired")
      .replaceAll(/(send Storage\.watch.*?timeout: 5s)\)/g, "$1, safe_until: now)")
      .replace("on Storage.watch::TimedOut", "on Storage.watch::{TimedOut | Expired}"),
  ]) {
    writeFileSync(join(dir, "writer.gamma"), app);
    const r = await batchRecovery(gamma, await selected(join(dir, "app.gamma")));
    assert.equal(r.status, "unverified");
    assert.match(r.error, /timer or expired request/);
    assert.deepEqual(r.cases, []);
  }
});

test("separate changes to ticket, answer, adapter timing, stale dispatch and checkpoint fail", t => {
  const { dir, mutate } = local(t);
  writeFileSync(join(dir, "probe.mjs"), `
    import { load } from "./compiler/bin/model/recovery.mjs";
    import { batchRecovery } from "./compiler/bin/model/batch-recovery.mjs";
    const gamma = process.argv[2], p = await load(gamma, "app.gamma");
    const r = await batchRecovery(gamma, { status:"sampled", compiled:p.digest, local:p.local });
    console.log(JSON.stringify({ status:r.status, error:r.error, tested:r.cases.length }));
  `);
  const store = "runtime/src/sqlite-store.ts", runner = "runtime/src/runner.ts";
  const send = "effects.execSend(structuredClone(claim))";
  const resume = "const result = this.#dispatch(task, id, { kind, payload }, true);";
  const dispatch = "return emitAll(store.dispatchEvent(machine, instanceId, event));";
  const cold = "const observed = cold(path, plan, saved);";
  for (const [path, from, to, expected, count] of [
    ["compiler/bin/model/batch-recovery.mjs", cold, `const changed = new DatabaseSync(path);
       changed.exec("UPDATE local_calls SET answer_json='{}' WHERE seq=1");
       changed.close(); ${cold}`, /Cold ticket and local answer/, 0],
    [store, "this.#queue = queue;", `this.#queue = queue;
      if (this.bootId === "second") this.db.exec("UPDATE local_calls SET attempt_id=8 WHERE seq=2");`,
      /queue, ownership/, 0],
    [store, resume, `if (this.bootId === "second" && id.includes("request-2"))
       payload = JSON.parse(this.db.prepare("SELECT answer_json FROM local_calls WHERE seq=1").get().answer_json);
       ${resume}`, /Wrong ticket, answer/, 0],
    [runner, send, `effects.execSend(structuredClone(claim.claimGen > 1 && claim.attemptId === 3
      ? { ...claim, timeoutMs: 4000 } : claim))`, /changed timeoutMs/, 3],
    [runner, send, `effects.execSend(structuredClone(claim.claimGen > 1
      ? { ...claim, payload: { ...claim.payload, batch: "other" } } : claim))`, /Adapter claim differs/, 0],
    [runner, dispatch, `if (store.bootId === "second" && event.claimGen === 1)
       store.db.exec("UPDATE local_calls SET attempt_id=8 WHERE seq=2");
       ${dispatch}`, /Old generation changed/, 0],
    ["compiler/bin/model/batch-worker.mjs", "JSON.stringify(marker)", 'JSON.stringify({ ...marker, slot:9 })',
      /did not reproduce/, 0],
  ]) {
    mutate(path, from, to);
    const result = invoke(dir, process.execPath, ["probe.mjs", gamma]);
    mutate(path, from, from);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "failed", result.stdout);
    assert.match(report.error, expected);
    assert.equal(report.tested, count);
  }
});
