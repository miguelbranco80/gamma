// Expectations below come from reading the programs and the store contract.
// None is passed to discovery. No example files or provider implementations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripped } from "./bare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { load } from "../../compiler/bin/model/recovery.mjs";

const repo = resolve(import.meta.dirname, "../..");
const gamma = join(repo, "compiler/bin/gamma");
const payout = "04-bench/exp2-payout/intro/payout.gamma";
const archive = "04-bench/exp6-first-use/files/main.gamma";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-recovery-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(file, options = ["--json"], expected = 0, root = repo) {
  const cli = join(root, "compiler/bin/recover.mjs");
  const call = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, gamma, file, ...options],
    { cwd: repo, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(call.error);
  assert.equal(call.status, expected, call.stderr + call.stdout.slice(-1200));
  return options.includes("--json") ? JSON.parse(call.stdout) : call.stdout;
}

const events = outcome => outcome.trace.filter(s => s.event).map(s => s.event);
function find(r, cut, kind) {
  const result = r.cases.find(c => c.cut === cut && c.kind === kind);
  assert.ok(result, cut + " " + kind);
  return result;
}

test("Payout cannot distinguish the two sides of recipient commit. A forced copy is separate from a program retry", () => {
  const r = run(payout);
  assert.equal(r.status, "sampled");
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(r.programRepeats, []);
  assert.equal(r.crashes, 6);
  assert.equal(r.redeliveries, 5);
  const before = find(r, "before-write", "Bank.pay"), after = find(r, "after-write", "Bank.pay");
  assert.equal(before.machineDigest, after.machineDigest);
  assert.ok(after.args.cents > 0);
  assert.deepEqual(after.interrupted.payload, after.args);
  assert.equal(before.saved.writes.length, 0);
  assert.deepEqual(after.saved.writes, [{ kind: "Bank.pay", payload: after.args, ordinary: 1, idempotent: 1 }]);
  assert.equal(after.saved.work[0].status, "Dispatched");
  assert.deepEqual(after.recovery.transportCopy, { ...after.saved.writes[0], ordinary: 2 });
  assert.deepEqual(new Set(after.recovery.outcomes.map(o => [...events(o), o.state.tag].join(" "))), new Set([
    "Bank.pay::UncertainCrash Bank.lookup::Found Paid",
    "Bank.pay::UncertainCrash Bank.lookup::Missing NeedsReview",
    "Bank.pay::UncertainCrash Bank.lookup::TimedOut NeedsReview",
  ]));
  for (const c of [before, after]) for (const o of c.recovery.outcomes) {
    assert.deepEqual(o.writes, c.saved.writes);
    assert.deepEqual(o.trace.filter(s => s.send).map(s => s.send), ["Bank.lookup"]);
  }
  const read = find(r, "read-in-flight", "Bank.lookup");
  const [check] = read.recovery.checks;
  assert.equal(check.event.claimGen, 1);
  assert.equal(check.activeGeneration, 2);
  for (const o of read.recovery.outcomes) {
    assert.equal(o.trace[0].attemptId, check.event.attemptId);
    assert.equal(o.trace[0].claimGen, 2);
  }
});

test("one changed decision repeats a payment after a negative answer without any transport copy", t => {
  const file = join(scratch(t), "retry.gamma");
  writeFileSync(file, readFileSync(join(repo, payout), "utf8")
    .replace("enter NeedsReview", "send Bank.pay(id, cents, timeout: 5s) enter Paying"));
  const r = run(file);
  assert.deepEqual(r.programRepeats.map(w => w.operation), ["Bank.pay"]);
  const { caseIndex, outcomeIndex } = r.programRepeats[0];
  const row = r.cases[caseIndex], outcome = row.recovery.outcomes[outcomeIndex];
  assert.equal(row.cut, "after-write");
  assert.deepEqual(events(outcome).slice(0, 2), ["Bank.pay::UncertainCrash", "Bank.lookup::TimedOut"]);
  const missing = row.recovery.outcomes.find(o => events(o).includes("Bank.lookup::Missing") && o.trace.some(s => s.repeat));
  assert.ok(missing);
  assert.deepEqual(events(missing).slice(0, 2), ["Bank.pay::UncertainCrash", "Bank.lookup::Missing"]);
  for (const repeat of [outcome, missing]) {
    assert.deepEqual(repeat.writes, [{ kind: "Bank.pay", payload: row.args, ordinary: 2, idempotent: 1 }]);
  }
});

test("Archive reaches a later write, obeys generated reply checks and shows the actual repeat in plain text", t => {
  const dir = join(scratch(t), "run");
  const text = run(archive, ["--out", dir]);
  assert.match(text, /Program repeated Vault\.publish/);
  assert.match(text, /Vault\.lookup::Absent .*send Vault\.publish again/);
  assert.match(text, /2 ordinary records, 1 with exact deduplication/);
  const r = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  assert.deepEqual(r.gaps, []);
  const row = find(r, "after-write", "Vault.publish");
  assert.deepEqual(row.prefix.filter(s => s.send).map(s => s.send), ["Vault.inspect", "Vault.publish"]);
  assert.equal(row.interrupted.attemptId, 2);
  const found = row.recovery.outcomes.find(o => events(o).includes("Vault.lookup::Found"));
  assert.equal(found.trace.find(s => s.send === "Vault.lookup").reply.value, row.args.sha256);
  assert.deepEqual(found.views.v1, { phase: "archived", digest: row.args.sha256 });
  assert.deepEqual(run(archive), r, "program-generated examples and report must be reproducible");
});

test("rollback, committed event IDs and fired timer IDs survive a real reboot", () => {
  const r = run("04-bench/exp6-first-use/appointments/main.gamma");
  const before = find(r, "before-input-commit", "CheckIn"), after = find(r, "input-committed", "CheckIn");
  assert.equal(before.saved.state.tag, "Waiting");
  assert.equal(before.recovery.outcomes[0].state.tag, "Present");
  assert.equal(after.saved.state.tag, "Present");
  assert.equal(before.recovery.redelivered, after.machineDigest);
  assert.deepEqual(before.recovery.checks, after.recovery.checks);
  assert.ok(after.recovery.checks[0].event.eventId);
  const fired = find(r, "pump-committed", "Expired");
  assert.equal(fired.recovery.checks[0].event.timerId, 1);
  assert.equal(fired.saved.state.tag, "NoShow");
  assert.equal(fired.prefix.at(-1).atMs, 3000);
});

test("the same read in two Print waits gets separate interruptions and a later write reaches a public answer", () => {
  const r = run("04-bench/exp6-first-use/print/main.gamma");
  assert.deepEqual(r.cases.filter(c => c.cut === "read-in-flight").map(c => c.state), ["Checking", "Reconciling"]);
  const row = find(r, "after-write", "Spool.create");
  assert.deepEqual(row.interrupted.payload, { key: row.args.operation, content: row.args.content });
  const found = row.recovery.outcomes.filter(o => events(o).includes("Spool.inspect::Found"));
  assert.ok(found.some(o => o.views.v1 === "Queued"));
  assert.ok(found.some(o => o.views.v1 === "Conflict"));
  assert.deepEqual(r.programRepeats, []);
});

function mutateHost(t, path, from, to) {
  const root = scratch(t);
  for (const dir of ["compiler/bin", "runtime/src"]) cpSync(join(repo, dir), join(root, dir), { recursive: true });
  const file = join(root, "runtime/src", path), source = readFileSync(file, "utf8");
  const mutated = source.replace(from, to);
  assert.notEqual(mutated, source);
  writeFileSync(file, mutated);
  return root;
}

const currentClaim = "AND claim_gen = ? AND status = 'Dispatched' AND kind = ?";
test("a one-line database mutation admits a stale answer during live read recovery", t => {
  const root = mutateHost(t, "sqlite-store.ts", currentClaim, "AND claim_gen >= ? AND status = 'Dispatched' AND kind = ?");
  const r = run(payout, ["--json"], 1, root);
  assert.equal(r.status, "failed");
  assert.match(r.message, /Replayed Bank\.lookup::Found was accepted or changed durable data/);
});

const payments = "04-bench/exp4-payments";
const publishing = "04-bench/exp5-publish";

test("a local call needs a real compatible peer. Libraries and ambiguous siblings cannot supply one", async t => {
  const folder = scratch(t), file = join(folder, "a.gamma");
  writeFileSync(file, stripped(publishing + "/publish.gamma"));
  writeFileSync(join(folder, "protocol.gamma"), stripped(publishing + "/protocol.gamma"));
  const missing = run(file, ["--json"], 1);
  assert.equal(missing.status, "unsupported");
  assert.match(missing.message, /No matching local peer/);
  assert.equal(run(join(folder, "protocol.gamma"), ["--json"], 1).status, "unsupported");
  const mismatch = run(file, ["--json", "--peer", payments + "/writer.gamma"], 1);
  assert.equal(mismatch.status, "unsupported");
  assert.match(mismatch.message, /same local interface/);
  for (const name of ["b", "c"]) writeFileSync(join(folder, name + ".gamma"), stripped(publishing + "/indexer.gamma"));
  const ambiguous = run(file, ["--json"], 1);
  assert.equal(ambiguous.status, "unsupported");
  assert.match(ambiguous.message, /Multiple matching peers/);
  const chosen = await load(gamma, file, false, join(folder, "b.gamma"));
  assert.equal(chosen.local.selection, "explicit");
  assert.equal(chosen.local.writer.file, join(folder, "b.gamma"));
  for (let i = 0; i < 17; i++) writeFileSync(join(folder, i + ".gamma"), "");
  assert.match(run(file, ["--json"], 1).message, /Over 16 adjacent/);
  const remote = join(folder, "remote.gamma");
  writeFileSync(remote, stripped(payout));
  assert.equal((await load(gamma, remote)).local, undefined);
  assert.equal(run(remote, ["--json", "--peer", file], 1).status, "unsupported");
});

test("review explains a missing local partner and can select a recovery peer outside the candidate folder", t => {
  const dir = scratch(t), peer = scratch(t);
  const app = join(dir, "app.gamma"), partner = join(peer, "indexer.gamma");
  writeFileSync(app, stripped(publishing + "/publish.gamma"));
  for (const folder of [dir, peer]) writeFileSync(join(folder, "protocol.gamma"), stripped(publishing + "/protocol.gamma"));
  writeFileSync(partner, stripped(publishing + "/indexer.gamma"));
  function check(status, ...args) {
    const r = spawnSync(gamma, ["review", app, "--brief", ...args],
      { cwd: repo, encoding:"utf8", timeout:120000, maxBuffer:8<<20 });
    assert.ifError(r.error);
    assert.equal(r.status, status, r.stderr + r.stdout);
    return r.stdout;
  }
  assert.match(check(2,"--peer",partner), /Use --recover with --peer/);
  const blocked = check(2,"--recover");
  assert.match(blocked, /UNVERIFIED/);
  assert.match(blocked, /Recovery unsupported .*No matching local peer.*--peer/);
  assert.doesNotMatch(blocked, /Restart tests/);
  assert.match(check(2,"--recover","--peer",payments+"/writer.gamma"), /same local interface/);
  const kept = join(dir, "audit");
  const paired = check(0,app,"--recover","--peer",partner,"--out",kept);
  assert.match(paired, /PRESERVED/);
  assert.match(paired, /matched the uninterrupted run through 6 extra process kills/);
  const result = JSON.parse(readFileSync(join(kept,"report.json"),"utf8"));
  assert.equal(result.evidence.recovery.local.selection, "explicit");
  assert.equal(result.evidence.recovery.local.writer.file, partner);
  assert.deepEqual(result.files, [app, app]);
});

test("the real Indexer loses a write reply, reclaims a read and resumes exactly one waiting publisher", t => {
  const dir = join(scratch(t), "trial");
  const text = run(publishing + "/indexer.gamma", ["--out", dir]);
  assert.match(text, /Local call Catalog\.publish · Publish v1 → Indexer v1/);
  assert.match(text, /caller remained in Committing/);
  assert.match(text, /Repository\.find::Known · Writer and caller committed together/);
  assert.match(text, /Program repeated Repository\.apply/);
  assert.match(text, /Repository\.find::Absent .*send Repository\.apply again/);
  assert.match(text, /Sample verifier/);
  const r = JSON.parse(readFileSync(join(dir, "report.json")));
  assert.equal(r.program, "Indexer");
  const assigning = find(r, "before-assignment", "Catalog.publish");
  const assigned = find(r, "assigned", "Catalog.publish");
  assert.equal(assigning.saved.local[0].batch, null);
  assert.equal(assigning.recovery.redelivered, assigned.machineDigest);
  const { batch, subject } = assigned.saved.local[0];
  assert.deepEqual(subject, assigned.args);
  assert.equal(assigned.saved.local[0].writer.state.tag, "Reading");
  assert.equal(assigned.saved.work[0].instanceId, batch);
  const before = find(r, "before-write", "Repository.apply"), after = find(r, "after-write", "Repository.apply");
  assert.equal(before.machineDigest, after.machineDigest);
  assert.deepEqual(before.saved.writes, []);
  assert.deepEqual(after.interrupted.payload.edit, subject);
  assert.equal(after.interrupted.instanceId, batch);
  assert.equal(after.saved.writes[0].ordinary, 1);
  const ends = after.recovery.outcomes.filter(o => o.reason === "terminal");
  assert.deepEqual(new Set(ends.map(o => o.views.v1.status)), new Set(["Conflict", "Published"]));
  for (const end of ends) {
    const [call] = end.local;
    assert.equal(call.writer.state.tag, "Complete");
    assert.deepEqual(call.answer.change, subject);
    assert.equal(call.answer.accepted, subject.base === call.answer.previous);
    assert.equal(call.answer.accepted, call.answer.previous !== call.answer.revision);
    assert.equal(call.answer.revision, end.views.v1.revision.value);
    assert.deepEqual(call.answer, end.trace.find(s => s.send === "Repository.find" && s.reply.tag === "Known").reply.value);
    assert.equal(end.trace.filter(s => s.event === "Catalog.publish::Decided").length, 1);
  }
  const [repeat] = r.programRepeats;
  assert.equal(r.cases[repeat.caseIndex].cut, "after-write");
  const end = after.recovery.outcomes[repeat.outcomeIndex];
  assert.deepEqual(events(end).slice(0, 3), ["Repository.apply::UncertainCrash", "Repository.find::Absent", "Repository.current::Head"]);
  assert.deepEqual(end.trace[repeat.stepIndex].payload, after.interrupted.payload);
  const pending = find(r, "before-local-commit", "Repository.find");
  const finished = find(r, "local-committed", "Repository.find::Known");
  assert.equal(pending.saved.state.tag, "Committing");
  assert.equal(pending.saved.local[0].answer, null);
  assert.equal(pending.saved.local[0].writer.state.tag, "Looking");
  const [check] = pending.recovery.checks;
  assert.equal(check.instanceId, batch);
  assert.equal(check.event.claimGen, 1);
  assert.equal(check.activeGeneration, 2);
  assert.equal(finished.saved.state.tag, "Returned");
  assert.equal(finished.saved.local[0].writer.state.tag, "Complete");
  assert.deepEqual(finished.saved.local[0].answer, check.event.payload);
  assert.deepEqual(finished.recovery.checks[0].event, check.event);
  assert.deepEqual(finished.recovery.outcomes[0].trace, []);
});

function barePayments(t) {
  const folder = scratch(t);
  const source = name => stripped(payments + "/" + name + ".gamma");
  writeFileSync(join(folder, "protocol.gamma"), source("protocol"));
  writeFileSync(join(folder, "older.gamma"), source("payout"));
  writeFileSync(join(folder, "later.gamma"), source("payout-v2"));
  const file = join(folder, "worker.gamma");
  writeFileSync(file, source("writer"));
  return file;
}

test("a renamed Writer and both caller versions need no contracts or examples. One changed decision repeats the write", t => {
  const file = barePayments(t);
  const positive = run(file);
  assert.equal(positive.local.selection, "latest version");
  assert.equal(positive.local.task.version, 2);
  assert.ok(positive.gaps.some(g => g.includes("--peer") && g.endsWith("older.gamma")));
  assert.deepEqual(positive.programRepeats, []);
  const lost = find(positive, "after-write", "Storage.write");
  assert.deepEqual(lost.prefix.filter(s => s.send).map(s => s.send), ["Approvals.check", "Bank.post", "Storage.write"]);
  assert.deepEqual(lost.interrupted.payload.head, lost.saved.local[0].subject);
  assert.ok(lost.recovery.outcomes.some(o => o.views.v1.status === "Paid"));
  for (const end of lost.recovery.outcomes) {
    assert.deepEqual(end.writes, lost.saved.writes);
    assert.equal(events(end)[0], "Storage.write::UncertainCrash");
  }
  const old = readFileSync(file, "utf8");
  const mutant = old.replace("on Storage.write::{Submitted | TimedOut | UncertainCrash}", `on Storage.write::UncertainCrash => {
      send Storage.write(batch, s.head, s.tail, timeout: 5s)
      stay Writing(s)
    }
    on Storage.write::{Submitted | TimedOut}`);
  assert.notEqual(mutant, old);
  writeFileSync(file, mutant);
  const stale = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(repo, "compiler/bin/model/recover-worker.mjs")], {
    input: JSON.stringify({ compiler: gamma, file: positive.local.task.file, peerFile: file,
      digest: positive.compiled, dir: scratch(t), target: { args: positive.arguments[0] } }),
    encoding: "utf8", timeout: 30000,
  });
  assert.ifError(stale.error);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Program changed during replay/);
  const negative = run(file, ["--json", "--peer", positive.local.task.file]);
  assert.equal(negative.local.selection, "explicit");
  assert.equal(negative.local.task.compiled, positive.local.task.compiled);
  assert.notEqual(negative.local.writer.compiled, positive.local.writer.compiled);
  assert.notEqual(negative.compiled, positive.compiled);
  assert.deepEqual(negative.programRepeats.map(r => r.operation), ["Storage.write"]);
  const [w] = negative.programRepeats;
  const row = negative.cases[w.caseIndex], outcome = row.recovery.outcomes[w.outcomeIndex];
  assert.equal(row.cut, "after-write");
  assert.deepEqual(outcome.trace.slice(0, w.stepIndex).map(s => s.event), ["Storage.write::UncertainCrash"]);
  assert.deepEqual(outcome.trace[w.stepIndex].payload, row.interrupted.payload);
  assert.deepEqual(outcome.writes.find(s => s.kind === "Storage.write"),
    { kind: "Storage.write", payload: row.interrupted.payload, ordinary: 2, idempotent: 1 });
});

test("an invented local receipt cannot stand in for a verifier", t => {
  const file = barePayments(t);
  writeFileSync(file, readFileSync(file, "utf8").replace("reply Ledger.record(s.head, receipt)",
    'reply Ledger.record(s.head, Evidence { operation: receipt.operation, posting: receipt.posting, entry: "invented" })'));
  const r = run(file, ["--json"], 1);
  assert.equal(r.status, "unsupported");
  assert.match(r.message, /direct echo/);
});

test("a host mutation saves the request in place of the answer", t => {
  const root = mutateHost(t, "local.ts", "JSON.stringify(item.value), first.seq, id", "JSON.stringify(original), first.seq, id");
  const r = run(publishing + "/publish.gamma", ["--json"], 1, root);
  assert.equal(r.status, "failed");
  assert.match(r.message, /Local answer was not recorded and delivered once/);
});

test("stale reads are checked on Writer instances even when the caller uses the same attempt ID", t => {
  const root = mutateHost(t, "sqlite-store.ts", currentClaim,
    "AND (claim_gen = ? OR EXISTS (SELECT 1 FROM local_calls WHERE batch = outbox.instance_id)) AND status = 'Dispatched' AND kind = ?");
  const r = run(publishing + "/publish.gamma", ["--json"], 1, root);
  assert.equal(r.status, "failed");
  assert.match(r.message, /Replayed Repository\.current::Head was accepted or changed durable data/);
  const caller = find(r, "read-in-flight", "Objects.inspect");
  const writer = find(r, "read-in-flight", "Repository.current");
  assert.equal(caller.interrupted.attemptId, writer.interrupted.attemptId);
  assert.notEqual(caller.interrupted.instanceId, writer.interrupted.instanceId);
  assert.equal(caller.recovery.checks[0].activeGeneration, 2);
});

test("typed caller probes reach a guarded payment without an example approval", () => {
  const file = "04-bench/exp2-payout/payout.gamma";
  // Use the public entry point, including the Rust launcher.
  const r = spawnSync(gamma, ["recover", file, "--json"], {
    cwd: repo, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr + r.stdout.slice(-500));
  const report = JSON.parse(r.stdout);
  assert.ok(report.discovery.equalityProbes > 0);
  const payment = find(report, "after-write", "Bank.bank_payout");
  const lookup = find(report, "read-in-flight", "Bank.bank_lookup");
  const order = payment.interrupted.payload;
  assert.equal(order.key, "payout:" + payment.args.req);
  assert.equal(order.token.req, payment.args.req);
  assert.equal(order.amount, payment.args.amount);
  assert.equal(lookup.interrupted.payload.key, order.key);
  // An uncertain recovery followed by a timeout also admits a second
  // command. This variant does not need a negative lookup result.
  const retry = payment.recovery.outcomes.find(o => events(o).includes("Bank.bank_lookup::TimedOut")
    && o.trace.some(s => s.repeat && s.send === "Bank.bank_payout"));
  assert.ok(retry);
  assert.equal(retry.writes.find(w => w.kind === "Bank.bank_payout").ordinary, 2);
  assert.equal(retry.writes.find(w => w.kind === "Bank.bank_payout").idempotent, 1);
  assert.ok(report.gaps.length > 0);
});

test("one expiry cancels a claimed write, but cannot recall a call already handed off", async t => {
  const source = `module Dispatch
version 1
external Store {
  send readonly inspect(timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired
  send write(key: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 { Waiting terminal Stopped terminal Finished }
machine Dispatch(key: String) uses Store {
  init() => {
    send Store.inspect(timeout: 1s, safe_until: now)
    send Store.write(key, timeout: 2s)
    enter Waiting
  }
  state Waiting {
    on Store.inspect::{Ready | TimedOut | Expired} => enter Stopped
    on Store.write::{Saved | TimedOut | UncertainCrash} => enter Finished
  }
}`;
  const dir = scratch(t);
  for (const earlier of [false,true]) {
    const file = join(dir, "case" + Number(earlier) + ".gamma");
    const lines = source.split("\n");
    const first = lines.findIndex(s => s.trimStart().startsWith("send Store.inspect"));
    assert.match(lines[first + 1],/send Store\.write/);
    if (earlier) [lines[first],lines[first + 1]] = [lines[first + 1],lines[first]];
    writeFileSync(file,lines.join("\n"));
    const machine = (await compile(gamma,file)).bindings.dispatchMachine;
    const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"one", nowMs:() => 0 });
    t.after(() => store.close());
    const effects = [];
    const runner = createRunner(machine,store,{
      execSend(claim) {
        assert.equal(claim.kind,"Store.write");
        effects.push([claim.payload.key,runner.getState("job").state.tag]);
        return { tag:"Saved" };
      },
    });
    runner.create("job",{ key:"batch" });
    const stats = await runner.pump("job");
    assert.equal(runner.getState("job").state.tag,"Stopped");
    assert.deepEqual(effects,earlier ? [["batch","Waiting"]] : []);
    assert.equal(stats.intentsExpired,1);
    assert.equal(stats.intentsDispatched,Number(earlier));
    const rows = store.db.prepare("SELECT status FROM outbox ORDER BY kind").all();
    assert.deepEqual(rows.map(x => x.status),["Settled","Cancelled"]);
    const result = run(file);
    assert.equal(result.status,"sampled");
    const created = find(result, "created", "Init");
    assert.equal(created.saved.work.length,2);
    assert.ok(created.recovery.outcomes.length);
    for (const o of created.recovery.outcomes) {
      assert.deepEqual(o.trace.map(t => t.send ?? t.event),
        earlier ? ["Store.write", "Store.inspect::Expired"] : ["Store.inspect::Expired"]);
      assert.equal(o.state.tag,"Stopped");
      assert.equal(o.writes.length,Number(earlier));
    }
  }
});
