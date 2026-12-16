import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { stripped, invoke } from "./bare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { transition } from "../../compiler/bin/model/observe.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { capture } from "../delivery-audit/capture.mjs";

const source = `module Trial
version 1

linear type Job { job_id: String }
external Jobs {
  send readonly drain(subject_id: String, timeout: Duration)
    -> Drained closes Job(job_id: subject_id) | TimedOut
  send readonly check(job_id: String, timeout: Duration)
    -> Drained closes Job(job_id) | TimedOut
}
event {}
states v1 {
  Waiting { job: Job }
  terminal Done
}
machine Trial(id: String) uses Jobs {
  init() => {
    let job = Job { job_id: id }
    send Jobs.drain(job.job_id, timeout: 5s)
    enter Waiting { job: job }
  }
  state Waiting(s) {
    on Jobs.drain::Drained => {
      let alias = s.job
      close alias
      enter Done
    }
    on Jobs.drain::TimedOut => {
      send Jobs.check(s.job.job_id, timeout: 5s)
      stay Waiting(s)
    }
    on Jobs.check::Drained => {
      close s.job
      enter Done
    }
    on Jobs.check::TimedOut => {
      send Jobs.check(s.job.job_id, timeout: 5s)
      stay Waiting(s)
    }
  }
}`;

let machine;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-keyed-"));
  try {
    const file = join(dir, "trial.gamma");
    writeFileSync(file, source);
    machine = (await compile(resolve(import.meta.dirname, "../../compiler/bin/gamma"), file)).bindings.trialMachine;
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function setup(t) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0, leaseDurationMs: 5 });
  t.after(() => store.close());
  const db = store.db;
  const claim = (id, now = 0) => store.claimPendingOutbox(id, now, machine.protocol.command)[0];
  const snapshot = () => ["envelopes", "outbox", "consumed_events"].map(table => db.prepare("SELECT * FROM " + table).all());
  store.createInstance(machine, "A", { id: "alpha" });
  return { store, db, claim, snapshot };
}

const reply = ({ kind, attemptId, claimGen }) => ({ kind: kind + "::Drained", attemptId, claimGen, eventId: "answer" });

test("an alias closes against the retired request, never a caller copy or another instance", t => {
  const { store, db, claim, snapshot } = setup(t);
  const original = claim("A");
  store.createInstance(machine, "B", { id: "alpha" });
  const other = claim("B"); // same operation, attempt and generation
  const update = id => db.prepare("UPDATE outbox SET payload_json = ? WHERE instance_id = 'A'")
    .run(JSON.stringify({ subjectId: id }));
  const event = { ...reply(original), request: original };
  update("beta"); // well-typed, changed after claim
  const before = snapshot();
  assert.throws(() => store.dispatchEvent(machine, "A", event), /handle.jobId to match request.subjectId/);
  assert.deepEqual(snapshot(), before); // still Dispatched, same handle, no dedup record
  assert.equal(store.dispatchEvent(machine, "B", reply(other)).state.tag, "Done");
  update("alpha");
  const traced = capture("A", machine, {}, () => 0);
  assert.equal(store.dispatchEvent(traced.machine, "A", event).state.tag, "Done");
  assert.equal(store.dispatchEvent(machine, "A", event).duplicate, true);
});

test("the shorthand checks the actual handle on a second attempt after timeout", t => {
  const { store, db, claim, snapshot } = setup(t);
  const first = claim("A");
  store.dispatchEvent(machine, "A", { kind: "Jobs.drain::TimedOut", attemptId: first.attemptId, claimGen: first.claimGen });
  const current = claim("A");
  assert.equal(current.kind, "Jobs.check");
  const change = id => db.prepare("UPDATE envelopes SET state_json = json_set(state_json, '$.value.job.jobId', ?) WHERE id = 'A'").run(id);
  change("beta");
  const before = snapshot();
  assert.throws(() => store.dispatchEvent(machine, "A", reply(current)), /handle.jobId to match request.jobId/);
  assert.deepEqual(snapshot(), before);
  change("alpha");
  assert.equal(store.dispatchEvent(machine, "A", reply(current)).state.tag, "Done");
});

test("stale generations, attempts and other valid reply kinds cannot retire the claim", t => {
  const { store, claim, snapshot } = setup(t);
  const first = claim("A");
  assert.ok(store.resetAbandonedReadonlyToPending("A", first.attemptId, first.claimGen, 5));
  const current = claim("A", 5);
  assert.equal(current.claimGen, first.claimGen + 1);
  const before = snapshot();
  for (const stale of [first, { ...current, attemptId: current.attemptId + 1 }, { ...current, kind: "Jobs.check" }]) {
    assert.equal(store.dispatchEvent(machine, "A", reply(stale)).duplicate, true);
    assert.deepEqual(snapshot(), before);
  }
  assert.equal(store.dispatchEvent(machine, "A", reply(current)).state.tag, "Done");
});

test("direct decisions require matching evidence and both decision models use their own pending command", () => {
  const program = { machine, views: {} };
  const args = { id: "alpha" };
  const { frame } = advance(program, undefined, { atMs: 0, init: args });
  const [command] = frame.pending;
  const request = { ...command, claimGen: 1 };
  const event = { ...reply(request), request };
  const direct = evidence => machine.step(frame.state, event, () => 2, 0, frame.context, evidence);
  for (const bad of [undefined, { ...request, kind: "Jobs.check" }, { ...request, attemptId: 2 }, { ...request, claimGen: 2 }]) {
    assert.throws(() => direct(bad), /matching outbox request/);
  }
  assert.equal(direct(request).nextState.tag, "Done");
  const decide = cmd => advance(program, { ...frame, pending: [cmd] }, { atMs: 1, event }).frame.state;
  const observe = cmd => transition(machine, args, frame.state, event.kind, cmd).nextState;
  for (const move of [decide, observe]) {
    assert.equal(move(command).tag, "Done");
    assert.throws(() => move({ ...command, payload: { subjectId: "beta" } }), /handle.jobId to match request.subjectId/);
  }
});

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function checked(t, program, error) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-subject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "job.gamma");
  writeFileSync(file, program);
  writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  const result = invoke(dir, gamma, ["check", file]);
  assert.equal(result.status, error ? 1 : 0, result.stderr || program);
  if (error) assert.match(result.stderr, error);
  return file;
}

test("the interface binds a scalar request argument to a field of a linear record", t => {
  const old = checked(t, source.replace("Job(job_id: subject_id)", "Job"));
  const next = checked(t, source);
  const diff = invoke(tmpdir(), gamma, ["compat", old, next, "--json"]);
  assert.ok(JSON.parse(diff.stdout).diagnostics.some(d => d.code === "E0412"), diff.stdout);
  for (const change of [
    "Job(other: subject_id)", "Job(job_id: unknown)", "Job(job_id: timeout)", "Job(job_id)",
  ]) checked(t, source.replace("Job(job_id: subject_id)", change), /E0211/);
  checked(t, source.replace("subject_id: String", "subject_id: Bool")
    .replace("Jobs.drain(job.job_id", "Jobs.drain(true"), /E0211/);
});

test("a wrong argument fails on issue or retry with no owner contract", t => {
  checked(t, source.replace("Jobs.drain(job.job_id", 'Jobs.drain("other"'), /E0211.+subject_id/);
  checked(t, source.replace("Jobs.check(s.job.job_id", 'Jobs.check("different"'), /E0211.+job_id/);
  checked(t, source.replace("Jobs.check(s.job.job_id", 'Jobs.check(if id == "a" { "a" } else { s.job.job_id }'), /E0211/);
  checked(t, source.replace("external Jobs", "fn copy(key: String) -> String { key }\nexternal Jobs")
    .replace("Jobs.drain(job.job_id", "Jobs.drain(copy(job.job_id)"));
});

test("a swap between a pair of jobs with the same type can happen on a later stay", t => {
  const pair = `module Pair
version 1
linear type Job { id: String }
external Api {
  send readonly run(id: String, timeout: Duration) -> Ready closes Job(id) | TimedOut lanes(left, right)
}
event { Rotate }
states v1 { Both { a: Job, b: Job } One(Job) terminal Done }
machine Pair(a: String, b: String) uses Api {
  init() => {
    send Api.run.left(a, timeout: 1s)
    enter Both { a: Job { id: a }, b: Job { id: b } }
  }
  state Both(s) {
    on Rotate => stay Both { a: s.a, b: s.b }
    on Api.run.left::TimedOut => {
      send Api.run.left(s.a.id, timeout: 1s)
      stay Both(s)
    }
    on Api.run.left::Ready => {
      close s.a
      send Api.run.right(s.b.id, timeout: 1s)
      enter One(s.b)
    }
  }
  state One(j) {
    ignore Rotate
    on Api.run.right::TimedOut => {
      send Api.run.right(j.id, timeout: 1s)
      stay One(j)
    }
    on Api.run.right::Ready => { close j enter Done }
  }
}`;
  checked(t, pair);
  checked(t, pair.replace("a: s.a, b: s.b", "a: s.b, b: s.a"), /E0211.+run.left/);
  checked(t, pair.replace("close s.a", "close s.b").replace("right(s.b.id", "right(s.a.id")
    .replace("One(s.b)", "One(s.a)"), /E0211.+run.left/);
});

test("repeated event payloads are only equal within a single reaction", t => {
  const job = source.replace("event {}", "event { Start(String) }")
    .replace("Waiting { job: Job }", "Idle Waiting { job: Job }")
    .replace("init() => {", "init() => enter Idle\n  state Idle { on Start(key) => {")
    .replace("job_id: id", "job_id: key").replace("Jobs.drain(job.job_id", "Jobs.drain(key")
    .replace("state Waiting(s) {", "} state Waiting(s) { on Start(key) => { send Jobs.drain(s.job.job_id, timeout: 5s) stay Waiting(s) }");
  checked(t, job);
  checked(t, job.replace("Jobs.drain(s.job.job_id", "Jobs.drain(key"), /E0211.+arrival/);
});

test("scheduler and payout can check every cancellation, including an optional sibling", t => {
  const scheduler = stripped("04-bench/exp1-scheduler/scheduler.gamma")
    .replaceAll(/closes ChildHandle\b(?!\()/g, "closes ChildHandle(child_id)");
  checked(t, scheduler);
  checked(t, scheduler.replace("cancel_child(task_id, r.child.child_id", "cancel_child(task_id, task_id"), /E0211.+cancel_child/);
  checked(t, scheduler.replace("probe_child(task_id, r.child.child_id", "probe_child(task_id, task_id"), /E0211.+probe_child/);
  const payout = stripped("04-bench/exp2-payout/payout.gamma")
    .replaceAll(/(Drained +closes \w+Handle)\b(?!\()/g, "$1(check_id)");
  checked(t, payout);
  for (const [which, handle] of [["budget", "bh"], ["compliance", "ch"]]) {
    const target = `cancel_`+which+"(req, "+handle+".check_id";
    const edit = payout.replace(target, "cancel_"+which+"(req, req");
    assert.notEqual(edit, payout);
    checked(t, edit, /E0211.+check_id/);
  }
});
