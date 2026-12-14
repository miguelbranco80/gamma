// A retry never checks the branch again. Every send agrees with the
// queued edit and its claimed observation, even when that claim is old.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../compiler/bin/model/load.mjs";
import { Archive, EMPTY } from "./exp5-publish/archive.ts";
import { adapters } from "./exp5-publish/adapters.ts";

const gamma = join(import.meta.dirname, "../compiler/bin/gamma");
const publisher = join(import.meta.dirname, "exp5-publish");
const original = join(publisher, "indexer.gamma");
const ever = `contract {
  invariant needs_read: always (pending(Repository.apply) ==> seen(Repository.current::Head))
  witness retry: seen(Repository.apply::Moved) && pending(Repository.apply)
}`;

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "gamma-rounds-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function changed(root) {
  const path = join(root, "indexer.gamma");
  const source = readFileSync(original, "utf8");
  const old = `on Repository.apply::Moved => {
      send Repository.current(s.head, timeout: 5s)
      enter Reading { head: s.head, tail: s.tail }`;
  assert.equal(source.split(old).length, 2);
  writeFileSync(path, source.replace(old, `on Repository.apply::Moved => {
      send Repository.apply(s.head, s.head.base, true, timeout: 5s)
      enter Applying { head: s.head, tail: s.tail }`));
  copyFileSync(join(publisher, "protocol.gamma"), join(root, "protocol.gamma"));
  return path;
}

function check(args, status) {
  const proc = spawnSync(gamma, [...args, "--json"], { encoding: "utf8", timeout: 90_000 });
  assert.ifError(proc.error);
  assert.equal(proc.status, status === "bounded" ? 0 : 1, proc.stderr + proc.stdout);
  const report = JSON.parse(proc.stdout);
  assert.equal(report.status, status, JSON.stringify(report.diagnostics ?? report.message));
  return report;
}

test("reading once passes the lifetime requirement while composed progress fails", t => {
  const root = temp(t);
  const worker = changed(root);
  const file = join(root, "ever.policy");
  writeFileSync(file, ever);
  // Keep the failing liveness rule on the app. Separate the weaker
  // lifetime observation in a temporary copy to test it in isolation.
  const weaker = join(root, "once.gamma");
  const code = readFileSync(worker, "utf8");
  writeFileSync(weaker, code.replace(/^  liveness check_write: .*$/m, ""));
  const checkOnce = check(["verify", weaker, "--policy", file, "--require", "Inv_needs_read", "--require", "Reach_retry"], "bounded");
  assert.equal(checkOnce.witnesses[0].status, "reached");
  assert.deepEqual(checkOnce.claims.map(c => c.name), ["Inv_needs_read"]);
  const policy = join(publisher, "indexer.policy");
  const args = ["--policy", policy, "--require", "Inv_refresh_after_move"];
  const report = check(["verify", worker, ...args], "counterexample");
  assert.equal(report.claims.find(c => c.status === "violated").name, "Inv_refresh_after_move");
  assert.deepEqual(report.trace.map(s => s.event), ["init", "Repository.current::Head", "Repository.apply::Moved"]);
  const fixed = check(["verify", original, ...args], "bounded");
  assert.deepEqual(fixed.witnesses.find(w => w.name === "Reach_new_proposal").trace.map(s => s.event),
    ["init", "Repository.current::Head", "Repository.apply::Moved", "Repository.current::Head"]);
  for (const mode of [[], ["--independent"]]) {
    const joint = check(["compose", join(publisher, "publish.gamma"), "--writer", worker, "--model",
      join(publisher, "pair.json"), ...mode], "counterexample");
    assert.equal(joint.message, "Completes");
    assert.ok(joint.trace.some(s => s.event === "Repository.apply::Moved"));
    assert.equal(joint.replayedPrefix, joint.trace.length);
  }
});

for (const retry of [false, true]) {
  test("a moved Git ref " + (retry ? "leaves a blind retry pending" : "causes a fresh read and a conflict"), async t => {
    const root = temp(t);
    const { bindings: { indexerProgram } } = await compile(gamma, retry ? changed(root) : original);
    const { bindings: { openPublish } } = await compile(gamma, join(publisher, "publish.gamma"));
    const archive = Archive.init(root);
    const io = adapters(archive);
    const channel = "guide";
    const peer = { operation: "other", channel, base: EMPTY, blob: archive.stage(Buffer.from("other")) };
    const answers = [], reads = [];
    io.externals.Repository.current = async ({ edit }) => {
      const value = archive.head(edit.channel);
      reads.push(value);
      return { tag: "Head", value };
    };
    io.externals.Repository.apply = async ({ edit, observed, accept }) => {
      if (!answers.length) assert.equal(archive.apply(peer, EMPTY, true), "Stored");
      const tag = archive.apply(edit, observed, accept);
      answers.push(tag);
      return { tag };
    };
    const db = join(root, "tasks.sqlite");
    const open = () => openPublish({ db, writer: indexerProgram, ...io });
    let service = open();
    try {
      const args = { channel, base: EMPTY, blob: archive.stage(Buffer.from("mine")) };
      service.for("A").submit("1", args);
      for (let i = 0; i < 16; i++) {
        service.flush();
        if (await service.step() === 0) break;
      }
      await service.close();
      service = open();
      for (let i = 0; i < 8; i++) if (await service.step() === 0) break;
      const status = service.for("A").resume("1").status("v1");
      assert.equal(archive.read(channel).toString(), "other");
      if (retry) {
        assert.equal(status.status, "Pending");
        assert.deepEqual(reads, [EMPTY]);
        assert.ok(answers.length >= 20 && answers.every(t => t === "Moved"), answers.join(","));
      } else {
        assert.deepEqual(reads, [EMPTY, archive.head(channel)]);
        assert.deepEqual(answers, ["Moved", "Stored"]);
        assert.equal(status.status, "Conflict");
        assert.equal(status.revision.value, archive.head(channel));
      }
    } finally { await service.close(); }
  });
}

const payout = join(import.meta.dirname, "exp2-payout");
const baseline = join(payout, "payout.gamma");

// Preserve the first lookup and skip it only after a second uncertain send.
function skipLookup(root) {
  const input = join(root, "payout.gamma");
  const source = readFileSync(baseline, "utf8");
  const handler = "on Bank.bank_payout::{TimedOut | UncertainCrash} => ";
  assert.equal(source.split(handler).length, 2);
  writeFileSync(input, source.replace(handler, handler + "if p.attempts >= 2 { enter RetryWait(p) } else "));
  copyFileSync(join(payout, "approval.gamma"), join(root, "approval.gamma"));
  return input;
}

async function attempts(program, outcome) {
  const { bindings: { payoutFlowMachine: machine } } = await compile(gamma, program);
  let now = 1000;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "repeat", nowMs: () => now });
  const send = e => assert.ok(store.dispatchEvent(machine, "p", e).accepted);
  const reply = (r, tag) => send({ kind: r.kind + "::" + tag, attemptId: r.attemptId, claimGen: r.claimGen });
  const claim = () => {
    const calls = store.claimPendingOutbox("p", now);
    assert.equal(calls.length, 1);
    return calls[0];
  };
  const wake = () => {
    now += 5000;
    const [timer] = store.findDueTimers("p", now);
    assert.equal(timer.name, "RetryNow");
    send({ kind: timer.name, timerId: timer.timerId });
  };
  try {
    store.createInstance(machine, "p", { req: "p", amount: 100 });
    for (const r of store.claimPendingOutbox("p", now)) reply(r, "Pass");
    send({ kind: "Approve", payload: { who: "a", sig: "sig:p:a", epoch: 1 } });
    const first = claim();
    assert.equal(first.kind, "Bank.bank_payout");
    reply(first, outcome);
    const lookup = claim();
    assert.equal(lookup.kind, "Bank.bank_lookup");
    reply(lookup, "NotFound");
    wake();
    const second = claim();
    assert.equal(second.kind, first.kind);
    assert.deepEqual(second.payload, first.payload);
    reply(second, outcome);
    if (store.getState("p").state.tag === "RetryWait") wake();
    const third = claim();
    assert.deepEqual(third.payload, third.kind === first.kind ? first.payload : lookup.payload);
    return third.kind;
  } finally { store.close(); }
}

test("the second ambiguous payout needs another lookup, even with the same amount and key", async t => {
  const root = temp(t);
  const mutant = skipLookup(root);
  const local = check(["verify", mutant], "bounded");
  assert.equal(local.claims.length, 9);
  const policy = join(payout, "payout.policy");
  const report = check(["verify", mutant, "--policy", policy], "counterexample");
  const broken = report.claims.find(c => c.status === "violated");
  assert.equal(broken.file, policy);
  assert.ok(["Inv_lookup_after_timeout", "Inv_lookup_after_crash"].includes(broken.name));
  assert.equal(report.trace.at(-1).event, "RetryNow");
  // The model abstracts p.attempts and can show the shortcut too early.
  // Run both actual second attempts, stopping at the SQLite outbox.
  for (const outcome of ["TimedOut", "UncertainCrash"]) {
    assert.equal(await attempts(baseline, outcome), "Bank.bank_lookup");
    assert.equal(await attempts(mutant, outcome), "Bank.bank_payout");
  }
});

test("the isolated worker detects a retry loop unless the model forces timeouts or hides a delivery", t => {
  const root = temp(t);
  const worker = changed(root);
  const dir = join(root, "isolated");
  const report = check(["verify", worker, "--require", "Live_check_write", "--out", dir], "counterexample");
  assert.equal(report.claims.find(c => c.status === "violated").name, "Live_check_write");
  assert.ok(report.trace.some(s => s.event === "Repository.apply::Moved"));
  const group = report.weakFairness.filter(a => a.includes("Repository_apply"));
  assert.equal(group.length, 1);
  for (const tag of ["Stored", "TimedOut", "UncertainCrash", "Moved"]) assert.ok(group[0].includes("__" + tag));

  // Recreate both abstraction errors independently on disposable models.
  const model = readFileSync(join(dir, "Indexer.tla"), "utf8");
  const force = model.replace("WF_vars(" + group[0] + ")",
    String.raw`WF_vars(past_safe_until /\ (Step_Applying_Repository_apply__TimedOut))`);
  const hide = model.replace(/retryTurns' = IF "Repository\.apply".*\n +THEN retryTurns .*/, "UNCHANGED retryTurns");
  const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname, "../tools/tla2tools.jar"));
  for (const [name, code] of [["force-timeout", force], ["hide-retry", hide]]) {
    assert.notEqual(code, model, name);
    const folder = mkdtempSync(join(root, name));
    copyFileSync(join(dir, "Indexer.cfg"), join(folder, "Indexer.cfg"));
    writeFileSync(join(folder, "Indexer.tla"), code);
    const proc = spawnSync("java", ["-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC",
      "-workers", "1", "-seed", "1", "-fp", "0", "-cleanup", "-config", "Indexer.cfg", "Indexer"],
      { cwd: folder, timeout: 30_000, encoding: "utf8" });
    assert.ifError(proc.error);
    assert.equal(proc.status, 0, proc.stdout + proc.stderr);
    assert.match(proc.stdout, /Model checking completed\. No error has been found\./);
    assert.match(proc.stdout, /[1-9]\d* distinct states found, 0 states left on queue\./);
  }
});

test("each cancellation must have its own progress promise", async t => {
  const root = temp(t);
  const { bindings: { payoutFlowMachine: machine } } = await compile(gamma, baseline);
  copyFileSync(join(payout, "approval.gamma"), join(root, "approval.gamma"));
  for (const job of ["budget", "compliance"]) {
    const op = "Checks.cancel_" + job;
    const input = join(root, job + ".gamma");
    const text = readFileSync(baseline, "utf8");
    assert.equal(text.split("fair " + op + "::Drained").length, 2);
    writeFileSync(input, text.replace("fair " + op + "::Drained", ""));
    const report = check(["verify", input], "counterexample");
    assert.ok(report.claims.some(c => c.status === "violated" && c.name.startsWith("Live_")));
    assert.ok(report.trace.some(e => e.event === op + "::TimedOut" || e.event === op + "::UncertainCrash"),
      JSON.stringify(report.trace));

    // The promise does not change how the program executes. Resolve the
    // other job and let this recipient withhold a final answer for 100 tries.
    const store = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 1000, bootId: "precondition" });
    try {
      store.createInstance(machine, "p", { req: "p", amount: 100 });
      const send = e => {
        const after = store.dispatchEvent(machine, "p", e);
        assert.ok(after.accepted);
        return after.state.tag;
      };
      const reply = (r, tag) => send({ kind: r.kind + "::" + tag, attemptId: r.attemptId, claimGen: r.claimGen });
      assert.equal(send({ kind: "Cancel" }), "Draining");
      const first = store.claimPendingOutbox("p", 1000);
      assert.equal(first.length, 2);
      assert.equal(reply(first.find(r => r.kind !== op), "Drained"), "Draining");
      let current = first.find(r => r.kind === op);
      for (let n = 0; n < 100; n++) {
        assert.equal(reply(current, n % 2 ? "UncertainCrash" : "TimedOut"), "Draining");
        const next = store.claimPendingOutbox("p", 1000);
        assert.equal(next.length, 1);
        assert.equal(next[0].kind, op);
        assert.notEqual(next[0].attemptId, current.attemptId);
        assert.deepEqual(next[0].payload, { req: "p", checkId: "p:" + job });
        current = next[0];
      }
      assert.equal(reply(current, "Drained"), "Cancelled");
      assert.equal(store.claimPendingOutbox("p", 1000).length, 0);
    } finally { store.close(); }
  }
});
