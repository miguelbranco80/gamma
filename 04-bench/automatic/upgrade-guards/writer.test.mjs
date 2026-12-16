import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardHistories } from "../../../compiler/bin/model/guard-history.mjs";
import { compareGuards, printGuards } from "../../../compiler/bin/model/guard-review.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { invoke, stripped } from "../bare.mjs";

const root = resolve(import.meta.dirname, "../../.."), gamma = join(root, "compiler/bin/gamma");
const publish = "04-bench/exp5-publish", payments = "04-bench/exp4-payments";

async function compare(t, folder, change = s => s, peer = true) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-writer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [writer, task] = folder === publish ? ["indexer", "publish"] : ["writer", "payout-v2"];
  const source = key => folder + "/" + key + ".gamma";
  const old = key => join(dir, key + ".gamma");
  const current = key => join(root, source(key));
  writeFileSync(old("protocol"), stripped(source("protocol")));
  writeFileSync(old(writer), change(stripped(source(writer))));
  if (peer) writeFileSync(old(task), stripped(source(task)));
  const files = [old(writer), current(writer)];
  const e = { compatibility: { status: "compatible" } };
  await compareGuards(gamma, files, e);
  assert.equal(e.guardAdmission.status, "loss", e.guardAdmission.error);
  assert.equal(e.guardProvenance.status, "analyzed", e.guardProvenance.error);
  return { dir, files, e, report: e.guardHistories, caller: old(task), guarded: current(task) };
}

function trials(report, route) {
  assert.equal(report.status, "changed", report.error ?? report.gaps.join("\n"));
  const cases = report.witnesses.filter(w => (w.event?.kind ?? w.operation) === route);
  assert.deepEqual(cases.map(w => w.command.status), ["Pending", "Dispatched"], report.gaps.join("\n"));
  for (const [i, w] of cases.entries()) {
    assert.ok(w.fromAssignedQueue && w.replayed && w.before.accepted && !w.after.accepted);
    assert.equal(w.command.claimGen, i);
    assert.equal(w.after.error, "ContractError");
    assert.ok(report.assignments.some(s => s.context.batch === w.context.batch && s.command.kind === w.operation));
    assert.equal(w.after.caller.id, w.before.caller.id);
    assert.equal(w.after.caller.resumed, false);
  }
  return cases;
}

test("the same Writer attempt can settle and resume a caller before an upgrade but fail on the next build", async t => {
  const { files, dir, caller, report, e } = await compare(t, publish);
  assert.equal(report.local.task.compiled, (await compile(gamma, caller)).digest);
  assert.match(report.scope, /synthetic verifier/);
  assert.equal(report.witnesses.length, 2);
  for (const w of trials(report, "Repository.find::Known")) {
    assert.deepEqual(w.prefix.filter(s => !s.claim).map(s => s.event), [
      "Init", "Objects.inspect::Present", "Init", "Repository.current::Head", "Repository.apply::Stored",
    ]);
    assert.equal(w.prefix[1].reply.value, w.prefix[0].args.blob);
    assert.equal(w.prefix[2].args.batch, w.context.batch);
    assert.deepEqual(w.queue.head, w.prefix[0].args);
    assert.deepEqual(w.queue.head, w.command.payload.edit);
    assert.notDeepEqual(w.event.payload.change, w.queue.head);
    assert.equal(w.event.attemptId, w.command.attemptId);
    assert.equal(w.event.claimGen, 1);
    assert.equal(w.before.caller.resumed, true);
    assert.equal(w.before.caller.state, "Returned");
    assert.equal(w.after.caller.state, "Committing");
    assert.deepEqual([w.before.status, w.before.state], ["Settled", "Complete"]);
    assert.deepEqual([w.after.status, w.after.state], ["Dispatched", "Looking"]);
    assert.match(w.after.message, /located_edit/);
    assert.match(w.message, /simulated Repository.find::Known/);
  }
  const lines = [];
  printGuards(e, JSON.stringify, s => lines.push(s));
  assert.match(lines.join("\n"), /resumed Catalog.publish by echoing the simulated reply.*stayed in Committing/);
  const result = invoke(dir, gamma, ["review", ...files, "--out", "review"]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /CHANGED/);
  assert.match(result.stdout, /resumed Catalog.publish by echoing the simulated reply/);
  const short = invoke(dir, gamma, ["review", ...files, "--brief"]);
  assert.equal(short.status,1,short.stdout);
  assert.match(short.stdout,/caller reached Returned before the edit\. Now it stays in Committing/);
});

test("a missing caller, a stricter previous caller or an accepted answer cannot establish a changed delivery", async t => {
  const { caller, guarded, files, e, report } = await compare(t, publish, undefined, false);
  assert.match(report.error, /No matching local peer/);
  assert.deepEqual(report.witnesses, []);
  // The Writer is unchanged. Its caller now rejects the bad receipt in
  // the previous release too. The nested decision must actually commit.
  writeFileSync(caller, readFileSync(guarded));
  const rejected = await guardHistories(gamma, files, e.guardAdmission);
  assert.equal(rejected.status, "unverified");
  assert.deepEqual(rejected.witnesses, []);
  assert.ok(rejected.assignments.some(a => a.command.kind === "Repository.find"));
  assert.match(rejected.gaps.join("\n"), /differs from direct admission/);
  writeFileSync(caller, stripped(publish + "/publish.gamma"));
  const altered = structuredClone(e.guardAdmission);
  const { lost } = altered.checks.find(c => c.reply === "Known");
  lost.result.value.change = lost.request.edit;
  const accepted = await guardHistories(gamma, files, altered);
  assert.equal(accepted.status, "unverified");
  assert.deepEqual(accepted.witnesses, []);
  assert.match(accepted.error, /Solver and generated protocol disagree/);
});

test("a stale send after advancing the queue only rejects a real second caller", async t => {
  const { report } = await compare(t, publish, s =>
    s.replace("send Repository.current(next,", "send Repository.current(s.head,"));
  for (const w of trials(report, "Repository.current")) {
    assert.equal(w.phase, "reopen");
    assert.match(w.after.message, /read_queued/);
    assert.equal(w.after.status, w.command.status);
    assert.equal(w.before.caller.resumed, false);
    assert.equal(w.before.caller.state, "Committing");
    assert.equal(w.queue.tail.tag, "None");
    const [first, second] = w.prefix.filter(s => s.event === "Init" && s.machine === "Publish");
    assert.equal(w.after.caller.id, second.instance);
    assert.deepEqual(w.queue.head, second.args);
    assert.deepEqual(w.command.payload.edit, first.args);
    assert.notDeepEqual(w.queue.head, first.args);
    assert.equal(w.prefix.filter(s => s.event === "Repository.find::Known").length, 1);
  }
});

test("a Writer dropping the second subject fails only after the queue assigns two callers", async t => {
  const { report } = await compare(t, payments, s =>
    s.replace("send Storage.write(batch, head, tail,", "send Storage.write(batch, head, None,"));
  for (const w of trials(report, "Storage.write")) {
    assert.equal(w.phase, "reopen");
    assert.match(w.after.message, /queued_batch/);
    assert.equal(w.queue.tail.tag, "Some");
    assert.equal(w.command.payload.tail.tag, "None");
    assert.deepEqual(w.queue.head, w.command.payload.head);
    assert.notDeepEqual(w.queue.head, w.queue.tail.value);
    assert.equal(w.after.status, w.command.status);
    assert.equal(w.before.caller.state, "Recording");
    assert.equal(w.before.caller.resumed, false);
  }
});

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-slugs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name, source) => {
    const path = join(dir, name + ".gamma");
    writeFileSync(path, source);
    return path;
  };
  file("schema", `module Shared
version 1
external Inbox {
  call verify(slug: String) -> Answer(String)
}`);
  file("request", `module Request
version 1
use "./schema.gamma"
type Decision = Received(String)
task Request(seq: String, slug: String) -> Decision key seq uses Inbox {
  let response: String = await Inbox.verify(slug) as Awaiting {
    Answer(answer) => resume answer
  }
  return Received(response)
}
type Progress { done: Bool }
view v1 -> Progress {
  Awaiting => Progress { done: false }
  Returned(_) => Progress { done: true }
}`);
  const base = `module Directory
version 1
use "./schema.gamma"
external Index {
  send readonly lookup(key: String, timeout: Duration) -> Found(String) | TimedOut
}
states v1 {
  Querying { current: String, pending: Option<String> }
  terminal Finished
}
machine Directory(batch: String) uses Inbox, Index {
  init(head: String, tail: Option<String>) => {
    send Index.lookup(head, timeout: 1s)
    enter Querying { current: head, pending: tail }
  }
  state Querying(q) {
    on Index.lookup::Found(s) => {
      reply Inbox.verify(q.current, s)
      match q.pending {
        Some(other) => {
          send Index.lookup(other, timeout: 1s)
          enter Querying { current: other, pending: None }
        }
        None => enter Finished
      }
    }
    on Index.lookup::TimedOut => {
      send Index.lookup(q.current, timeout: 1s)
      stay Querying(q)
    }
  }
}`;
  return { file, base };
}

test("different ticket keys can submit the same scalar, hiding a stale send after the first answer", async t => {
  const { file, base } = directory(t);
  const current = file("current", base + `
contract { enforce same on Index.lookup(input) from Inbox.verify(first) => input == first }`);
  for (const stale of [false, true]) {
    const prior = file("prior", stale ? base.replace("send Index.lookup(other,", "send Index.lookup(q.current,") : base);
    const e = { compatibility: { status: "compatible" } };
    await compareGuards(gamma, [prior, current], e);
    const [proof] = e.guardProvenance.checks;
    assert.equal(proof.status, stale ? "open" : "preserved");
    const report = e.guardHistories;
    const pair = report.assignments.find(a => a.queue.tail.tag === "Some");
    assert.notEqual(pair.queue.head, pair.queue.tail.value);
    if (!stale) assert.deepEqual(report.witnesses, []);
    else for (const w of trials(report, "Index.lookup")) {
      const [a, b] = w.prefix;
      assert.notEqual(a.args.seq, b.args.seq);
      assert.notEqual(a.args.slug, b.args.slug);
      assert.equal(w.command.payload.key, a.args.slug);
      assert.equal(w.queue.head, b.args.slug);
      assert.equal(w.after.caller.id, b.instance);
      assert.equal(w.after.caller.state, "Awaiting");
      assert.match(w.after.message, /same failed/);
    }
  }
});

test("keep an existing Writer echo rule active when the solver chose an answer to a different request", async t => {
  const { file, base } = directory(t);
  const guarded = guard => base + `
contract {
  enforce own on Index.lookup(input) from Inbox.verify(first) => input == first
  enforce slug_echo on Index.lookup::Found(input, answer) => answer == input${guard}
}`;
  const prior = file("prior", guarded(""));
  for (const restrict of [' && answer == ""', ' && answer != "unseen"']) {
    const e = { compatibility: { status: "compatible" } };
    await compareGuards(gamma, [prior, file("current", guarded(restrict))], e);
    assert.equal(e.guardAdmission.status, "loss");
    const { lost } = e.guardAdmission.checks.find(c => c.reply === "Found");
    assert.equal(lost.request.key, lost.result.value);
    const report = e.guardHistories;
    assert.ok(report.assignments.every(a => a.command.payload.key !== lost.result.value));
    if (restrict.includes("unseen")) {
      assert.equal(report.status, "unverified");
      assert.deepEqual(report.witnesses, []);
      continue;
    }
    for (const w of trials(report, "Index.lookup::Found")) {
      assert.equal(w.sampledReply, true);
      assert.equal(w.event.payload, w.queue.head);
      assert.equal(w.event.payload, w.command.payload.key);
      assert.equal(w.before.caller.resumed, true);
      assert.match(w.after.message, /slug_echo/);
    }
  }
});
