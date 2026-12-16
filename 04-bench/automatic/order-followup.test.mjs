// Hand-written expectations. Only the Gamma source goes to the sampler.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function sample(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-followup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  writeFileSync(file, text);
  return {
    run: () => orderSamples(gamma, file),
    review: () => invoke(dir, gamma, ["review", "app.gamma"]).stdout,
  };
}

const race = `module Publish
version 1

external Catalog {
  send readonly read(key: String, timeout: Duration) -> Found | TimedOut lanes(left, right)
  send readonly confirm(id: String, timeout: Duration) -> Accepted | TimedOut
}
states v1 { Looking Waiting(String) terminal Done(String) }
machine Publish() uses Catalog {
  init() => {
    send Catalog.read.left("one", timeout: 4s)
    send Catalog.read.right("two", timeout: 4s)
    enter Looking
  }
  state Looking {
    on Catalog.read.left::Found => {
      send Catalog.confirm("fixed", timeout: 3s)
      enter Waiting("left")
    }
    on Catalog.read.right::Found => {
      send Catalog.confirm("fixed", timeout: 3s)
      enter Waiting("right")
    }
    on Catalog.read.left::TimedOut | Catalog.read.right::TimedOut => enter Done("late")
  }
  state Waiting(choice) {
    on Catalog.confirm::Accepted => enter Done(choice)
    on Catalog.confirm::TimedOut => enter Done("timeout")
  }
}
view v1 -> String {
  Looking => "looking"
  Waiting(choice) => "waiting"
  Done(choice) => choice
}`;

test("the same third answer reveals which read won", async t => {
  const app = sample(t, race);
  const r = await app.run();
  assert.equal(r.status, "sampled", r.error);
  assert.equal(r.explored.compared, 1);
  assert.equal(r.explored.different, 0);
  assert.equal(r.explored.followups, 1);
  assert.equal(r.explored.differentFollowups, 1);
  assert.equal(r.differences.length, 1);
  const [d] = r.differences;
  assert.ok(d.replayed);
  assert.deepEqual(d.before.map(s => [s.event.attemptId, s.status]), [[1, "handled"], [2, "retired"]]);
  assert.deepEqual(d.after.map(s => [s.event.attemptId, s.status]), [[2, "handled"], [1, "retired"]]);
  const { event, request, immediate, committed } = d.followup;
  assert.deepEqual(immediate, {
    views: { v1: "waiting" }, done: false, emits: [],
    requests: [{ kind: "Catalog.confirm", timeoutMs: 3000, safeUntilMs: null, payload: { id: "fixed" } }],
  });
  assert.deepEqual(event, { kind: "Catalog.confirm::Accepted", attemptId: 3, claimGen: 1 });
  assert.equal(request.attemptId, 3);
  assert.deepEqual(request.payload, { id: "fixed" });
  assert.deepEqual(d.furtherCalls, [[request], [request]]);
  for (const steps of committed) assert.deepEqual(steps.map(s => [s.event, s.atMs, s.state]), [[event.kind, 0, "Done"]]);
  assert.deepEqual(d.change, { path: "views.v1", before: "left", after: "right" });
  assert.ok(d.outcomes.every(o => o.done && !o.requests.length));
  assert.match(app.review(), /Observations match after the pair\. Both then receive Catalog\.confirm::Accepted #3 at 0ms/);
});

test("a hidden choice or a rejected answer cannot stand in for a public difference", async t => {
  const hidden = await sample(t, race.replace("Done(choice) => choice", 'Done(choice) => "finished"')).run();
  assert.equal(hidden.explored.followups, 1);
  assert.deepEqual(hidden.differences, []);
  const guarded = await sample(t, race + "\ncontract { enforce reject on Catalog.confirm::Accepted(id) => id != id }").run();
  assert.equal(guarded.explored.skippedFollowups, 1);
  assert.equal(guarded.explored.followups, 0);
  assert.ok(guarded.gaps.includes("ContractError"));
  assert.deepEqual(guarded.differences, []);
});

test("many valid next replies share a bounded replay budget", async t => {
  const answers = Array.from({ length: 20 }, (_, i) => "OK" + i).join(" | ");
  const wide = race.replace("Accepted |", answers + " |")
    .replace("::Accepted => enter Done(choice)", `::{${answers}} => enter Done("same")`);
  const r = await sample(t, wide).run();
  assert.equal(r.explored.followups, 16);
  assert.ok(r.gaps.includes("followups"));
  assert.deepEqual(r.differences, []);
});

test("even matching IDs cannot justify a common reply to different outgoing requests", async t => {
  const proto = SqliteGammaStore.prototype;
  const claim = proto.claimPendingOutbox;
  t.mock.method(proto, "claimPendingOutbox", function (...args) {
    const rows = claim.apply(this, args);
    const confirm = rows.find(r => r.kind === "Catalog.confirm");
    if (confirm && this.db.prepare("SELECT status FROM outbox WHERE attempt_id=1").get().status === "Settled") {
      confirm.payload.id = "different";
    }
    return rows;
  });
  const r = await sample(t, race).run();
  assert.equal(r.explored.skippedFollowups, 1);
  assert.ok(r.gaps.includes("Different follow-up claims"));
  assert.deepEqual(r.differences, []);
});

const visit = `module Visit
version 1
event { CheckIn }
states v1 { Waiting Held(String) terminal Done(String) }
machine Visit() {
  init() => enter Waiting
  state Waiting after 2s => Closed {
    on Closed => enter Held("late")
    on CheckIn => enter Held("present")
  }
  state Held(answer) after 1s => Publish {
    ignore CheckIn
    on Publish => enter Done(answer)
  }
}
view v1 -> String {
  Waiting => "waiting"
  Held(answer) => "pending"
  Done(answer) => answer
}`;

test("both orders still look pending until the same later alarm fires", async t => {
  const r = await sample(t, visit).run();
  assert.equal(r.explored.different, 0);
  assert.equal(r.differences.length, 1);
  const [d] = r.differences;
  assert.equal(d.atMs, 2000);
  assert.equal(d.after[1].status, "cancelled");
  assert.equal(d.followup.immediate.views.v1, "pending");
  assert.equal(d.followup.atMs, 3000);
  assert.deepEqual(d.followup.event, { kind: "Publish", timerId: 2, payload: { at: 3000 } });
  assert.deepEqual(d.change, { path: "views.v1", before: "late", after: "present" });

  // On reentry a new alarm can have the same name and deadline as the old one.
  const reset = await sample(t, visit.replace("ignore CheckIn", "on CheckIn => enter Held(answer)")).run();
  assert.ok(reset.gaps.includes("unmatched follow-up timer"));
  assert.ok(reset.differences.every(d => !d.followup));
});

const queue = `module Batch
version 1
event { Add Publish }
states v1 { Waiting Held terminal Done(String) }
machine Batch() {
  init() => enter Waiting
  state Waiting after 0ms => Alarm {
    defer Add, Alarm
    on Publish => enter Held
  }
  state Held {
    on Add => enter Done("add")
    on Alarm => enter Done("alarm")
    ignore Publish
  }
}
view v1 -> String {
  Waiting => "waiting"
  Held => "pending"
  Done(answer) => answer
}`;

test("one more caller exposes the order of two deferred events in the same state", async t => {
  const example = sample(t, queue);
  const text = example.review();
  assert.match(text, /^ANALYZED/);
  assert.match(text, /Observations match after the pair\. Both then receive Publish at 0ms/);
  const r = await example.run();
  assert.ok(r.differences.some(d => !d.followup));
  const d = r.differences.find(d => d.followup);
  assert.deepEqual(d.before.map(s => [s.event.kind, s.status]), [["Alarm", "deferred"], ["Add", "deferred"]]);
  assert.deepEqual(d.followup.event, { kind: "Publish" });
  assert.deepEqual(d.followup.committed.map(steps => steps.map(s => [s.phase, s.event])), [
    [["Step", "Publish"], ["Replay", "Alarm"]], [["Step", "Publish"], ["Replay", "Add"]],
  ]);
  assert.deepEqual(d.change, { path: "views.v1", before: "alarm", after: "add" });
});
