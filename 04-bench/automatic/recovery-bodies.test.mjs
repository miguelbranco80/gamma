// The test checks values omitted from scalar proofs. The real CLI runs
// the program and both SQLite recipients, with no app-specific examples.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkBodies, requireSampledBodies } from "../../compiler/bin/model/recovery-bodies.mjs";
import { stripped } from "./bare.mjs";
import { fixture } from "./recovery-fixture.mjs";

const store = "runtime/src/sqlite-store.ts";
const sample = `module Mailing
version 1
type Mail { id: String, note: Option<String> }
external Post {
  send file(letter: Mail, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 { Sending terminal Done }
machine Mailing(id: String) uses Post {
  init() => {
    send Post.file(Mail { id: id, note: Some("café") }, timeout: 3s)
    enter Sending
  }
  state Sending {
    on Post.file::{Saved | TimedOut | UncertainCrash} => enter Done
  }
}`;
function discrepancy(c, boundary, mutate) {
  const edited = structuredClone(c);
  mutate(edited);
  const result = checkBodies([edited]);
  assert.equal(result.status, "disagreement");
  assert.equal(result.firstMismatch.boundary, boundary);
  return result.firstMismatch;
}

test("a complete mailed record survives the kill, including its optional note", t => {
  const { run, dir } = fixture(t, sample);
  const r = run();
  assert.equal(r.bodies.status, "sampled");
  assert.deepEqual(r.bodies, checkBodies(r.cases));
  requireSampledBodies(r);
  assert.throws(()=>requireSampledBodies({cases:[],bodies:checkBodies([])}),/No request body/);
  assert.throws(()=>requireSampledBodies({cases:[],bodies:r.bodies}),/Incomplete recovery body/);
  const altered = structuredClone(r.cases);
  altered.find(c=>c.cut==="after-write").saved.writes[0].ordinary++;
  assert.throws(()=>requireSampledBodies({cases:altered,bodies:checkBodies(altered)}),/mismatch at recipient/);
  const c = r.cases.find(c => c.cut === "after-write");
  const expected = { letter:{ id:c.args.id, note:{ tag:"Some", value:"café" } } };
  assert.deepEqual(c.prefix[0].issued[0].payload, expected);
  assert.deepEqual(c.interrupted.payload, expected);
  assert.deepEqual(c.saved.writes, [{ kind:"Post.file", payload:expected, ordinary:1, idempotent:1 }]);
  assert.equal(checkBodies([c]).observations.adapter.before, 1);
  assert.equal(discrepancy(c, "recipient", x => x.saved.writes[0].ordinary++).actual.ordinary, 2);
  discrepancy(c, "recipient", x => x.saved.writes[0].idempotent--);
  discrepancy(c, "recipient", x => x.saved.writes.push(x.saved.writes[0]));
  discrepancy(c, "recipient", x => x.saved.writes.pop());
  discrepancy(c, "recipient", x => x.prefix.at(-1).repeat = true);
  discrepancy(c, "adapter", x => x.interrupted.payload.letter.note.value = "edited");
  discrepancy(c, "adapter", x => x.prefix.at(-1).payload.letter.note = { tag:"None" });
  const before = r.cases.find(c => c.cut === "before-write");
  assert.deepEqual(before.saved.writes, []);
  discrepancy(before, "adapter", x => x.interrupted.payload.letter.id = "edited");
  // A deliberately different source is consistent with its own command.
  writeFileSync(join(dir, "app.gamma"), sample.replace('Some("café")', "None"));
  assert.equal(run().cases[0].saved.work[0].payload.letter.note.tag, "None");
});

test("catch a different well-typed body at persistence, settlement or handoff", t => {
  const { run, mutate } = fixture(t, sample);
  const persist = "JSON.stringify(cmd.payload ?? null)";
  mutate(store, persist, persist + '.replace("café", "tea")');
  const outbox = run(/outbox disagrees/).bodies.firstMismatch;
  assert.equal(outbox.expected.letter.note.value, "café");
  assert.equal(outbox.actual.letter.note.value, "tea");
  assert.equal(outbox.status, "Pending");
  mutate(store, "SET status = 'Settled'", "SET status = 'Settled', payload_json = replace(payload_json, 'café', 'tea')");
  assert.equal(run(/outbox disagrees/).bodies.firstMismatch.status, "Settled");
  mutate(store, persist, persist);
  mutate("runtime/src/runner.ts", "effects.execSend(structuredClone(claim))",
    'effects.execSend(JSON.parse(JSON.stringify(claim).replace("café", "tea")))');
  const diff = run(/adapter disagrees/).bodies.firstMismatch;
  assert.equal(diff.actual.letter.note.value, "tea");
  assert.equal(diff.kind, "Post.file");
});

test("an extra deduplication row cannot hide behind the ordinary recipient log", t => {
  const { run, mutate } = fixture(t, sample);
  const record = "const repeat = !insert.run(key).changes;";
  mutate("compiler/bin/model/recovery.mjs", record, record + ' insert.run(key.replace("café", "tea"));');
  const { expected, actual } = run(/recipient disagrees/).bodies.firstMismatch;
  assert.equal(expected, null);
  assert.equal(actual.payload.letter.note.value, "tea");
  assert.deepEqual([actual.ordinary, actual.idempotent], [0, 1]);
});

test("assignment preserves the whole subject, including the original posting", t => {
  const source = name => stripped("04-bench/exp4-payments/" + name + ".gamma");
  const { run, dir } = fixture(t, source("payout"));
  for (const name of ["protocol", "writer"]) writeFileSync(join(dir, name + ".gamma"), source(name));
  const r = run();
  const c = r.cases.find(c => c.cut === "assigned");
  const call = c.prefix.flatMap(t => t.calls ?? [])[0];
  assert.deepEqual(call.subject, c.saved.local[0].subject);
  assert.deepEqual(call.subject, c.saved.work[0].payload.head);
  assert.equal(call.subject.posting, c.prefix.find(t => t.event === "Bank.post::Posted").answer);
  const edit = discrepancy(c, "local", x => x.recovery.outcomes[0].local[0].subject.posting = "elsewhere");
  assert.equal(edit.expected.posting, call.subject.posting);
  assert.equal(edit.outcomeIndex, 0);
  discrepancy(c, "local", x => x.saved.local.shift());
  discrepancy(c, "local", x => x.saved.local[0].attemptId++);
  const read = r.cases.find(c => c.cut === "read-in-flight");
  const changed = discrepancy(read, "adapter", x => x.interrupted.payload = {});
  assert.equal(changed.attemptId, read.interrupted.attemptId);
  assert.ok(r.bodies.observations.local.after > 0);
});
