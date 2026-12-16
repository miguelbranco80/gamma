// Check the automatic archive as written by the public review command.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const mixed = `module Hold
version 1
event { Next Save }
states v1 { Waiting Holding Open terminal Done }
machine Hold {
  init() => enter Waiting
  state Waiting after 10ms => Alarm {
    defer Alarm, Save
    on Next => enter Holding
  }
  state Holding after 20ms => Alarm {
    defer Alarm, Save
    on Next => enter Open
  }
  state Open {
    on Alarm => stay Open
    on Save => stay Open
    on Next => enter Done
  }
}`;
const callers = mixed.replaceAll("defer Alarm, Save", "ignore Alarm\n    defer Save");

function review(t, source, expected = 0) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-queue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma"), out = join(dir, "review");
  writeFileSync(file, source);
  const p = spawnSync(gamma, ["review", file, "--json", "--out", out], { encoding: "utf8", timeout: 30000 });
  assert.ifError(p.error);
  assert.equal(p.status, expected, p.stderr + p.stdout);
  const r = JSON.parse(p.stdout);
  if (expected) return r;
  assert.equal(r.status, "analyzed");
  assert.equal(r.evidence.currentExecutions.status, "sampled");
  const archive = join(out, "current"), input = readArchive(archive);
  const reject = (edit, reason) => {
    const changed = structuredClone(input);
    edit(changed);
    assert.throws(() => graph(changed), reason);
  };
  return { input, archive, file, reject };
}

test("two timer firings and two caller inputs can occupy one ordered queue", async t => {
  const { input, file, archive, reject } = review(t, mixed);
  const { vertices } = graph(input);
  assert.ok(vertices.some(v => v.tag === "Open" && v.replay && v.deferred.join() === "Save,Alarm,Save,Alarm"));
  assert.deepEqual(input.report.bounds, { instances: 1, maxDeferred: 4, maxDeferredCallers: 2, maxDeferredTimers: 2 });

  reject(a => a.cfg = a.cfg.replace("INVARIANT DeferredTimerCapacity", ""), /TLC configuration/);
  reject(a => a.cfg += "INVARIANT DeferredTimerCapacity\n", /TLC configuration/);
  reject(a => a.cfg = a.cfg.replace("CHECK_DEADLOCK TRUE", "CHECK_DEADLOCK FALSE"), /TLC configuration/);
  reject(a => delete a.report.projection.timerDeclarations[0].deferred, /timer declarations/);
  reject(a => a.report.bounds.maxDeferredTimers++, /queue bounds/);
  reject(a => a.tla = a.tla.replace("MaxDeferredTimers == 2", "MaxDeferredTimers == 3"), /queue definitions/);
  reject(a => a.tla = a.tla.replace('{"Holding", "Waiting"}', '{"Waiting"}'), /timer capacity/);
  reject(a => a.dot = a.dot.replaceAll("deferred = <<>>", 'deferred = <<\\"Alarm\\", \\"Alarm\\">>'), /no room/);
  reject(a => a.dot = a.dot.replaceAll("deferred = <<>>", 'deferred = <<\\"Save\\", \\"Save\\", \\"Save\\">>'), /exceeds/);

  // Same state tags, but the new executable consumes its first alarm.
  writeFileSync(file, callers);
  const result = await crosscheck(gamma, file, archive);
  assert.equal(result.status, "disagreement", result.error);
  assert.ok(result.disagreement.replayed);
  assert.equal(result.disagreement.taken.event, "Alarm");
});

test("ordinary caller queues still require the original configuration", t => {
  const { input, reject } = review(t, callers);
  assert.deepEqual(input.report.bounds, { instances: 1, maxDeferred: 2 });
  reject(a => a.cfg += "INVARIANT DeferredTimerCapacity\n", /TLC configuration/);
  reject(a => a.cfg += "INVARIANT Other\n", /TLC configuration/);
  reject(a => a.report.bounds.maxDeferred++, /queue bounds/);
  reject(a => a.report.projection.timerDeclarations[0].deferred = true, /timer declarations/);
});

test("a possible third firing still stops the review", t => {
  const r = review(t, mixed.replace("Next => enter Holding", "Next => enter Waiting"), 2);
  assert.equal(r.status, "unverified");
  assert.equal(r.evidence.current.diagnostics[0].code, "E0817");
  assert.equal(r.evidence.currentExecutions, undefined);
});
