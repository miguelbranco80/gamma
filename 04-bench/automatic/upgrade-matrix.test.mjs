import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { probe, v2 } from "./ignored-probe.mjs";

const compiler = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const timers = ["ignore Tick", "defer Tick", "on Tick => stay Waiting", "on Tick => enter Done"];
const replies = ["ignore Service.read::TimedOut", "on Service.read::TimedOut => stay Waiting",
  "on Service.read::TimedOut => enter Done"];

async function releases(root) {
  const cases = [];
  for (const timer of timers) for (const reply of replies) for (const version of [1, 2]) {
    const source = probe.replace("timeout: 1s", "timeout: 1ms")
      .replace(timers[0], timer).replace(replies[0], reply);
    const file = join(root, cases.length + ".gamma");
    writeFileSync(file, version === 1 ? source : v2(source));
    const { bindings } = await compile(compiler, file);
    cases.push({ file, machine: bindings.probeMachine, version, timer: timers.indexOf(timer), reply: replies.indexOf(reply) });
  }
  return cases;
}

function checkpoints(old) {
  const paths = [];
  for (const answer of [false, true]) for (const fire of [false, true]) {
    let now = 0;
    const dbPath = old.file + "-" + answer + "-" + fire + ".sqlite";
    const seed = new SqliteGammaStore({ dbPath, bootId: "before", nowMs: () => now });
    try {
      seed.createInstance(old.machine, "job", {});
      if (answer) {
        const [claim] = seed.claimPendingOutbox("job", now);
        now = 1;
        seed.dispatchEvent(old.machine, "job", {
          kind: "Service.read::TimedOut", attemptId: claim.attemptId, claimGen: claim.claimGen,
        });
      }
      if (fire) {
        now = 5;
        const [timer] = seed.findDueTimers("job", now);
        if (timer) seed.dispatchEvent(old.machine, "job", {
          kind: "Tick", timerId: timer.timerId, payload: { at: timer.dueAtMs },
        });
      }
      paths.push({ dbPath, state: seed.getState("job").state });
    } finally { seed.close(); }
  }
  return paths;
}

test("each compatible timer and reply pair can reopen all four saved histories", async t => {
  const root = mkdtempSync(join(tmpdir(), "gamma-live-releases-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const candidates = await releases(root);
  let pairs = 0, accepted = 0, restarts = 0;
  const errors = [];
  for (const old of candidates.filter(x => x.version === 1)) {
    const saved = checkpoints(old);
    for (const next of candidates) {
      pairs++;
      // Expected matrix by hand. A deferred alarm must stay deferred.
      // A spent alarm rules out any destination requiring an active one.
      // A handler must stay a handler, while an ignore can be replaced.
      const ok = [[0, 1, 2], [1], [2], [2, 3]][old.timer].includes(next.timer) &&
        [[0, 1, 2], [1, 2], [1, 2]][old.reply].includes(next.reply);
      const r = spawnSync(compiler, ["compat", old.file, next.file, "--json"], { encoding: "utf8", timeout: 20000 });
      assert.ifError(r.error);
      assert.equal(r.status, ok ? 0 : 1, r.stdout + r.stderr);
      assert.equal(JSON.parse(r.stdout).status, ok ? "compatible" : "incompatible");
      if (!ok) continue;
      accepted++;
      for (const { dbPath: before, state } of saved) {
        const dbPath = before + "-" + pairs;
        copyFileSync(before, dbPath);
        const store = new SqliteGammaStore({ dbPath, bootId: "after", nowMs: () => 6 });
        try {
          restarts++;
          store.upgrade(next.machine);
          const after = store.getState("job");
          assert.equal(after.schemaVer, next.version);
          assert.deepEqual(after.state, state);
        } catch (e) {
          errors.push({ before, next: next.file, error: e.message });
        } finally { store.close(); }
      }
    }
  }
  assert.deepEqual({ pairs, accepted, restarts }, { pairs: 288, accepted: 98, restarts: 392 });
  assert.deepEqual(errors, []);
});
