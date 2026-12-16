// The program contains no assertions. The optional policy is separate.
// SQLite checks below infer neither the expected winner nor the route from TLC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setImmediate } from "node:timers/promises";
import { compile, coverage } from "../../../compiler/bin/model/load.mjs";

const root = resolve(import.meta.dirname, "../../..");
const bin = join(root, "compiler/bin/gamma");
const source = readFileSync(join(import.meta.dirname, "race.gamma"), "utf8");
const policy = join(import.meta.dirname, "race.policy");
const old = source.replace(" lanes(left, right)", "")
  .replace("    on Api.read.right::Ready => enter Right\n", "")
  .replace(" | Api.read.right::TimedOut", "")
  .replaceAll("Api.read.left", "Api.read").replaceAll("Api.read.right", "Api.read");
const left = "Api.read.left", right = "Api.read.right";
const ready = "::Ready", timeout = "::TimedOut";

function file(t, code = source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-lanes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = join(dir, "race.gamma");
  writeFileSync(name, code);
  return name;
}

function cli(args, ok = true) {
  const r = spawnSync(bin, args, {
    cwd: root, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  assert.equal(r.status === 0, ok, r.stderr + r.stdout.slice(0, 1500));
  return r;
}
const verify = (path, args, ok) => JSON.parse(cli(["verify", path, ...args, "--json"], ok).stdout);
const rows = client => client.store.db.prepare(
  "SELECT attempt_id, claim_gen, kind, status FROM outbox ORDER BY attempt_id").all().map(r => ({ ...r }));

test("the counted model keeps both anonymous reads, but cannot select a right winner", async t => {
  const path = file(t, old);
  const report = verify(path, ["--automatic"]);
  assert.equal(report.status, "analyzed");
  assert.equal(report.automatic.requests[0].maxSends, 2);
  assert.equal(report.automatic.operations[0].maxPending, 2);
  assert.deepEqual(report.automatic.unreached, ["Right"]);
  const both = old.replace("on Api.read::Ready => enter Left",
    'on Api.read::Ready => { send Api.read("next", timeout: 1s) stay Waiting }');
  const collision = verify(file(t, both), ["--automatic"], false);
  assert.equal(collision.status, "unverified");
  assert.equal(collision.diagnostics[0].code, "E0804");
  assert.match(collision.diagnostics[0].help, /distinct declared lanes/);
  const { bindings: { createRace, raceMachine } } = await compile(bin, path);
  for (const winner of [1, 2]) {
    const client = createRace({ db: ":memory:", externals: {} });
    try {
      client.create("id", {});
      const claims = client.store.claimPendingOutbox("id", 1, raceMachine.protocol.command);
      assert.deepEqual(claims.map(c => c.kind), ["Api.read", "Api.read"]);
      const deliver = (attemptId, tag) => client.runner.dispatch("id", {
        kind: "Api.read" + tag, attemptId, claimGen: 1,
      });
      deliver(3 - winner, timeout);
      assert.deepEqual(rows(client).filter(r => r.status === "Dispatched").map(r => r.attempt_id), [winner]);
      assert.equal(deliver(winner, ready).state.tag, "Left");
    } finally { await client.close(); }
  }
});

test("automatic checks count individual lanes and keep the sibling live on a retry", t => {
  const r = verify(file(t), ["--automatic"]);
  assert.equal(r.status, "analyzed");
  assert.equal(r.automatic.omittedContractItems, 0);
  assert.deepEqual(r.automatic.unreached, []);
  assert.deepEqual(r.automatic.requests.map(b => [b.operation, b.method, b.lane, b.maxSends]),
    [[left, "Api.read", "left", 1], [right, "Api.read", "right", 1]]);
  const lost = r.automatic.operations.map(o => [o.operation, o.cancelBeforeReply.trace.at(-1).event]);
  assert.deepEqual(lost, [[left, right + ready], [right, left + ready]]);
  const replacement = source.replace("on Api.read.left::TimedOut | Api.read.right::TimedOut => stay Waiting",
    'on Api.read.left::TimedOut => stay Waiting\n    on Api.read.right::TimedOut => { send Api.read.right("again", timeout: 1s) stay Waiting }');
  const retry = verify(file(t, replacement), ["--automatic"]);
  assert.deepEqual(retry.automatic.requests.map(b => b.maxSends), [1, null]);
  const duplicate = replacement.replace('send Api.read.right("again"', 'send Api.read.left("again"');
  const bad = verify(file(t, duplicate), ["--automatic"], false);
  assert.ok(bad.diagnostics.some(d => d.code === "E0804" && d.message.includes(left)));
});

test("a separate public policy counts both routes and catches a swapped winner", t => {
  const r = verify(file(t), ["--policy", policy]);
  assert.equal(r.status, "bounded");
  assert.equal(r.claims.length, 3);
  assert.ok(r.claims.every(c => c.status === "bounded"));
  assert.deepEqual(r.witnesses.map(w => w.status), ["reached", "reached", "reached"]);
  const [both, second, first] = r.witnesses;
  assert.deepEqual(both.trace[0].sent, { [left]: 1, [right]: 1 });
  assert.deepEqual(second.trace.slice(1).map(s => s.event), [left + timeout, right + ready]);
  assert.deepEqual(first.trace.slice(1).map(s => s.event), [right + timeout, left + ready]);
  const mutant = source.replace("right::Ready => enter Right", "right::Ready => enter Left");
  const wrong = verify(file(t, mutant), ["--policy", policy], false);
  assert.equal(wrong.status, "counterexample");
  assert.equal(wrong.claims.find(c => c.status === "violated").name, "Inv_left_won");
  assert.equal(wrong.trace.at(-1).event, right + ready);
  assert.equal(wrong.trace.at(-1).views.v1, "left");
});

test("bad lanes, incompatible stored routes and unsupported consumers fail closed", async t => {
  for (const [bad, reason] of [
    [source.replace("send Api.read.left(", "send Api.read("), /Choose a declared lane/],
    [source.replace("right::Ready", "other::Ready"), /Choose a declared lane/],
    [source.replace("left, right", "left, left"), /duplicate operation/],
    [source.replace("left, right", "left, right) send readonly read(timeout: Duration) -> TimedOut lanes(other"), /declare all lanes/],
    [source.replace("left, right)", "left, right) emit read()"), /ordinary method/],
    [source.replace("send readonly read", "call read"), /only remote sends/],
    [source + "\ncontract { enforce all on Api.read(key) => true }", /Choose a declared lane/],
  ]) {
    const r = cli(["check", file(t, bad)], false);
    assert.match(r.stderr + r.stdout, reason);
  }
  const before = file(t, old), path = file(t);
  const changed = JSON.parse(cli(["compat", before, path, "--json"], false).stdout);
  assert.ok(changed.diagnostics.some(d => d.code === "E0412" && d.message.includes("have no lane")));
  const { bindings: { createRace } } = await compile(bin, before);
  const { bindings: { raceMachine } } = await compile(bin, path);
  const client = createRace({ db: ":memory:", externals: {} });
  try {
    client.create("id", {});
    const original = rows(client);
    assert.throws(() => client.store.upgrade(raceMachine), /would strand Api\.read/);
    assert.deepEqual(rows(client), original);
  } finally { await client.close(); }
  assert.throws(() => coverage(raceMachine, {}), /named lanes/);
  const outcomes = verify(path, ["--outcomes", "04-bench/exp2-payout/intro/payout.outcomes.json"], false);
  assert.equal(outcomes.status, "unverified");
  assert.match(outcomes.outcomes.message, /Named lanes/);
  const window = cli(["verify", path, "--fixed-window", left + "=1s"], false);
  assert.match(window.stderr + window.stdout, /expected --fixed-window/);
});

test("generated adapter receives just read twice. Reboot rejects both stale generation and wrong route", async t => {
  const path = file(t);
  const { bindings: { createRace, raceMachine } } = await compile(bin, path);
  for (const winner of [1, 2]) {
    const db = path + winner + ".sqlite";
    const first = createRace({ db, bootId: "one", nowMs: () => 1, externals: {} });
    first.create("id", {});
    const claims = first.store.claimPendingOutbox("id", 1, raceMachine.protocol.command);
    assert.deepEqual(claims.map(c => [c.attemptId, c.claimGen, c.kind]), [[1, 1, left], [2, 1, right]]);
    await first.close();

    const received = [];
    const client = createRace({ db, bootId: "two", nowMs: () => 2, externals: { Api: {
      read(args, { attemptId, claimGen }) {
        const { promise, resolve } = Promise.withResolvers();
        received.push({ args, attemptId, claimGen, resolve });
        return promise;
      },
    } } });
    const pump = client.runner.pump("id");
    try {
      assert.deepEqual(received.map(c => [c.args, c.attemptId, c.claimGen]),
        [[{ key: "first" }, 1, 2], [{ key: "second" }, 2, 2]]);
      const snapshot = rows(client);
      const [active, other] = [claims[winner - 1], claims[2 - winner]];
      for (const [kind, claimGen] of [[active.kind, 1], [other.kind, 2]]) {
        const stale = client.runner.dispatch("id", { kind: kind + ready, attemptId: winner, claimGen });
        assert.ok(!stale.accepted && stale.duplicate);
        assert.deepEqual(rows(client), snapshot);
      }
      received[winner - 1].resolve({ tag: "Ready" });
      await setImmediate();
      assert.equal(client.get("id").state.tag, winner === 1 ? "Left" : "Right");
      received[2 - winner].resolve({ tag: "Ready" });
      assert.equal((await pump).abandonedRecovered, 2);
      assert.deepEqual(rows(client).map(r => r.status), winner === 1 ? ["Settled", "Cancelled"] : ["Cancelled", "Settled"]);
    } finally {
      for (const call of received) call.resolve({ tag: "TimedOut" });
      await pump;
      await client.close();
    }
  }
});

test("removing the database route check lets the wrong reply win", async t => {
  const path = file(t);
  const runtime = path + ".runtime";
  cpSync(join(root, "runtime/src"), runtime, { recursive: true });
  const store = join(runtime, "sqlite-store.ts");
  const code = readFileSync(store, "utf8");
  const mutant = code.replace("AND status = 'Dispatched' AND kind = ?", "AND status = 'Dispatched' AND (? IS NOT NULL)");
  assert.notEqual(mutant, code);
  writeFileSync(store, mutant);
  const { bindings: { createRace, raceMachine } } = await compile(bin, path, pathToFileURL(join(runtime, "index.ts")).href);
  const client = createRace({ db: ":memory:", externals: {} });
  try {
    client.create("id", {});
    const [a] = client.store.claimPendingOutbox("id", 1, raceMachine.protocol.command);
    assert.equal(a.kind, left);
    const forged = client.runner.dispatch("id", { kind: right + ready, attemptId: a.attemptId, claimGen: a.claimGen });
    assert.equal(forged.accepted, true);
    assert.equal(forged.state.tag, "Right");
    assert.equal(rows(client)[0].kind, left);
    assert.equal(rows(client)[0].status, "Settled");
  } finally { await client.close(); }
});

test("lane-specific enforcement still runs. A different lane cannot hide an identical repeat from recovery", async t => {
  const guarded = source + '\ncontract { enforce exact on Api.read.left(key) => key == "first" }';
  const wrong = guarded.replace('Api.read.left("first"', 'Api.read.left("wrong"');
  const { bindings: { createRace } } = await compile(bin, file(t, wrong));
  const client = createRace({ db: ":memory:", externals: {} });
  try {
    assert.throws(() => client.create("id", {}), /Contract exact failed on Api\.read\.left/);
    assert.deepEqual(rows(client), []);
  } finally { await client.close(); }
  const failover = 'module Retry\nversion 1\n' +
    'external Api { send post(key: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash lanes(one, two) }\n' +
    'states v1 { Posting Trying terminal Done }\nmachine Retry uses Api {\n' +
    ' init() => { send Api.post.one("job", timeout: 1s) enter Posting }\n' +
    ' state Posting {\n' +
    '   on Api.post.one::UncertainCrash => { send Api.post.two("job", timeout: 1s) enter Trying }\n' +
    '   on Api.post.one::{Ok | TimedOut} => enter Done }\n' +
    ' state Trying { on Api.post.two::{Ok | TimedOut | UncertainCrash} => enter Done }\n}';
  const report = JSON.parse(cli(["recover", file(t, failover), "--json"]).stdout);
  assert.deepEqual(report.programRepeats.map(s => s.operation), ["Api.post"]);
  const [w] = report.programRepeats;
  const cause = report.cases[w.caseIndex];
  assert.equal(cause.kind, "Api.post.one");
  assert.equal(cause.cut, "after-write");
  const outcome = cause.recovery.outcomes[w.outcomeIndex];
  assert.equal(outcome.trace[w.stepIndex].send, "Api.post.two");
  assert.deepEqual(outcome.writes, [{ kind: "Api.post", payload: { key: "job" }, ordinary: 2, idempotent: 1 }]);
});
