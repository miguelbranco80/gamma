// The independent expectations come from the fixture text. Recovery gets
// only the .gamma files. Mutations run on private copies of the real host.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { invoke, stripped } from "./bare.mjs";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");
const request = `module Request
version 1
external Api {
  send readonly fetch(key: String, timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired
}
states v1 { Reading(Nat) Backoff(Nat) terminal Done }
machine Request(key: String) uses Api {
  init() => {
    send Api.fetch(key, timeout: 1s, safe_until: now + 5s)
    enter Reading(0)
  }
  state Reading(n) {
    on Api.fetch::TimedOut => if n < 1 { enter Backoff(n + 1) } else { enter Done }
    on Api.fetch::{Ready | Expired} => enter Done
  }
  state Backoff(n) after 10ms => Wake {
    on Wake => {
      send Api.fetch(key, timeout: 2s, safe_until: now + 10s)
      enter Reading(n)
    }
  }
}`;
const persist = "runtime/src/sqlite-store.ts", runner = "runtime/src/runner.ts";
const send = "effects.execSend(structuredClone(claim))";

function fixture(t, text = request) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-metadata-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), text);
  const original = new Map();
  for (const name of ["compiler/bin", "runtime/src"]) cpSync(join(root, name), join(dir, name), { recursive: true });
  function mutate(path, from, to) {
    const file = join(dir, path);
    if (!original.has(file)) original.set(file, readFileSync(file, "utf8"));
    const code = original.get(file);
    assert.equal(code.split(from).length, 2, from);
    writeFileSync(file, code.replace(from, to));
  }
  function run(error) {
    const result = invoke(dir, process.execPath, ["compiler/bin/recover.mjs", gamma, "app.gamma", "--json"]);
    assert.equal(result.status, error ? 1 : 0, result.stderr + result.stdout.slice(-420));
    const r = JSON.parse(result.stdout);
    if (error) {
      assert.equal(r.status, "failed");
      assert.match(r.message, error);
    } else assert.equal(r.status, "sampled", r.message);
    return r;
  }
  return { dir, mutate, run };
}

test("reclaim keeps the original budget, a timed retry has a new clock and new settings", t => {
  const { run, dir } = fixture(t);
  const r = run();
  assert.equal(r.dispatchMetadata.status, "sampled");
  assert.deepEqual(r.dispatchMetadata.withCutoff, ["Api.fetch"]);
  const read = r.cases.find(c => c.cut === "read-in-flight");
  const first = { kind: "Api.fetch", attemptId: 1, readonly: true, timeoutMs: 1000, safeUntilMs: 5000 };
  assert.deepEqual(read.prefix[0].issued, [first]);
  for (const row of [read.saved.work[0], read.interrupted]) {
    for (const [k, v] of Object.entries(first)) assert.equal(row[k], v);
    assert.equal(row.claimGen, 1);
  }
  const retry = read.recovery.outcomes.find(o => o.trace.some(t => t.event === "Wake"));
  const sends = retry.trace.filter(t => t.send);
  assert.deepEqual(sends.map(t => [t.attemptId, t.claimGen, t.atMs, t.timeoutMs, t.safeUntilMs]),
    [[1, 2, 0, 1000, 5000], [2, 1, 10, 2000, 10010]]);
  assert.deepEqual(retry.trace.find(t => t.event === "Wake").issued,
    [{ ...first, attemptId: 2, timeoutMs: 2000, safeUntilMs: 10010 }]);
  // Consistency with a changed source is not a policy on its duration.
  writeFileSync(join(dir, "app.gamma"), request.replace("timeout: 1s", "timeout: 8s"));
  assert.equal(run().cases[0].prefix[0].issued[0].timeoutMs, 8000);
});

test("the store can preserve a wrong yet well-typed duration or deadline through a restart", t => {
  const { mutate, run } = fixture(t);
  const field = "cmd.safeUntilMs ?? null,";
  for (const [from, to, error] of [
    [field, "cmd.safeUntilMs + 172800000,", /Outbox Api.fetch sample #1 changed safeUntilMs from 5000 to 172805000/],
    [field, "null,", /changed safeUntilMs from 5000 to null/],
    [field, "cmd.attemptId === 1 ? cmd.safeUntilMs : 10000,", /#2 changed safeUntilMs from 10010 to 10000/],
    ["cmd.timeoutMs,", "cmd.timeoutMs + 1,", /changed timeoutMs from 1000 to 1001/],
    // Aliasing the decision's command object would hide this edit.
    ["for (const cmd of res.outboxCmds) {", "for (const cmd of res.outboxCmds) { cmd.timeoutMs++;", /changed timeoutMs/],
    ["cmd.readonly ? 1 : 0,", "0,", /changed readonly from true to false/],
    ["machine.init(args, alloc, now, ctx)", "machine.init(args, alloc, now + 1, ctx)", /different clock/],
    // A successful observer return cannot be assumed. SQLite reports the
    // observer's failure only after the transaction has already committed.
    ["nowMs: now,", "nowMs: now + 1,", /Committed trace disagrees/],
    ["SET status = 'Settled'", "SET status = 'Settled', timeout_ms = 3", /changed timeoutMs from 1000 to 3/],
  ]) {
    mutate(persist, from, to);
    run(error);
  }
});

test("the restart check uses the issuing decision retained outside the database", t => {
  const { mutate, run } = fixture(t);
  // Neither the row nor the cold-image fingerprint has changed. A verifier
  // reconstructing its expectation from the saved row would miss the edit.
  mutate("compiler/bin/model/recover-worker.mjs", "function kill() {",
    "function kill() { data.trace[0].issued[0].timeoutMs = 4000;");
  run(/Outbox .* changed timeoutMs from 4000 to 1000/);
});

test("only a reclaimed read receives an altered timeout. Review must fail", t => {
  const { mutate, run, dir } = fixture(t);
  mutate(runner, send, "effects.execSend(structuredClone(claim.claimGen > 1 ? { ...claim, timeoutMs: 6000 } : claim))");
  const failed = run(/Adapter Api.fetch sample #1 changed timeoutMs from 1000 to 6000/);
  assert.equal(failed.cases.at(-1).cut, "read-in-flight");
  assert.equal(failed.cases.at(-1).interrupted.timeoutMs, 1000);
  // Feed this one actual result into the ordinary review gate.
  symlinkSync(gamma, join(dir, "real"));
  writeFileSync(join(dir, "failed.json"), JSON.stringify(failed));
  writeFileSync(join(dir, "proxy"), '#!/bin/sh\nif [ "$1" = recover ]; then cat failed.json; exit 1; fi\nexec ./real "$@"\n',
    { mode: 0o755 });
  const review = invoke(dir, process.execPath, ["compiler/bin/review.mjs", "./proxy", "app.gamma", "--recover", "--json"]);
  assert.equal(review.status, 1, review.stderr);
  const r = JSON.parse(review.stdout);
  assert.equal(r.status, "failed");
  assert.equal(r.evidence.currentExecutions.status, "sampled");
  assert.equal(r.evidence.recovery.message, failed.message);
});

test("reject deleted adapter fields, premature expiry and a call at the exact cutoff", t => {
  const { mutate, run, dir } = fixture(t);
  mutate(runner, send, "effects.execSend(structuredClone({ ...claim, safeUntilMs: undefined }))");
  run(/Adapter .* changed safeUntilMs from 5000 to undefined/);
  mutate(runner, send, "effects.execSend(structuredClone({ ...claim, timeoutMs: undefined }))");
  run(/Adapter .* changed timeoutMs from 1000 to undefined/);
  const condition = "sendNow >= claim.safeUntilMs";
  mutate(runner, condition, "sendNow + 5000 >= claim.safeUntilMs");
  run(/Early or invalid expiry/);
  writeFileSync(join(dir, "app.gamma"), request.replace("now + 5s", "now"));
  mutate(runner, condition, condition);
  const exact = run();
  assert.deepEqual(exact.dispatchMetadata.adapter, []);
  assert.equal(exact.cases[0].prefix[0].issued[0].safeUntilMs, 0);
  assert.equal(exact.cases[0].recovery.outcomes[0].trace[0].event, "Api.fetch::Expired");
  mutate(runner, condition, "sendNow > claim.safeUntilMs");
  run(/Adapter received Api.fetch at or after its dispatch cutoff/);
});

test("task and assigned Writer both have an attempt 1 with different timeouts", t => {
  const source = name => stripped("04-bench/exp5-publish/" + name + ".gamma");
  const { mutate, run, dir } = fixture(t, source("indexer").replaceAll("timeout: 5s", "timeout: 1700ms"));
  for (const name of ["protocol", "publish"]) writeFileSync(join(dir, name + ".gamma"), source(name));
  const r = run();
  const c = r.cases.find(c => c.cut === "assigned");
  assert.deepEqual(c.prefix.flatMap(t => t.issued?.map(i => [t.machine, i.attemptId, i.timeoutMs]) ?? []),
    [["Publish", 1, 5000], ["Indexer", 1, 1700]]);
  assert.ok(r.dispatchMetadata.adapter.includes("Indexer/Repository.current"));
  assert.equal(c.saved.work[0].timeoutMs, 1700);
  assert.equal(c.saved.work[0].safeUntilMs, null);
  mutate(persist, "cmd.timeoutMs,", 'cmd.kind === "Repository.current" ? 5000 : cmd.timeoutMs,');
  run(/Outbox Repository.current .* #1 changed timeoutMs from 1700 to 5000/);
});
