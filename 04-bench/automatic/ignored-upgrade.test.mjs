import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { upgrade } from "../../compiler/bin/model/upgrade.mjs";
import { probe, v2 } from "./ignored-probe.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const timer = probe.replace("ignore Tick", "on Tick => stay Waiting");
const reply = probe.replace("ignore Service.read::TimedOut", "on Service.read::TimedOut => stay Waiting");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ignored-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let index = 0;
  async function app(text) {
    const file = join(dir, ++index + ".gamma");
    writeFileSync(file, text);
    const { bindings } = await compile(gamma, file);
    return { file, machine: bindings.probeMachine };
  }
  function create(machine, edit = () => {}) {
    const dbPath = join(dir, ++index + ".sqlite");
    const open = (bootId, clock = () => 0) => new SqliteGammaStore({ dbPath, bootId, nowMs: clock });
    const first = open("old");
    try {
      first.createInstance(machine, "job", {});
      edit(first);
    } finally { first.close(); }
    return (clock) => {
      const store = open("new", clock);
      t.after(() => store.close());
      return store;
    };
  }
  return { app, create };
}

function compare(a, b, status) {
  const run = spawnSync(gamma, ["compat", a.file, b.file, "--json"], { encoding: "utf8", timeout: 20000 });
  assert.ifError(run.error);
  assert.equal(run.status, status === "compatible" ? 0 : 1, run.stdout + run.stderr);
  const checked = JSON.parse(run.stdout);
  assert.equal(checked.status, status);
  return checked.diagnostics.map(d => d.code);
}

test("claimed read and active timer can still retire under the same explicit ignores after restart", async t => {
  const { app, create } = fixture(t);
  const old = await app(probe), next = await app(v2(probe));
  assert.deepEqual(compare(old, next, "compatible"), []);
  const samples = await upgrade(gamma, [old.file, next.file]);
  assert.equal(samples.status, "sampled", samples.error);
  assert.ok(samples.explored.pending && samples.explored.timers && samples.explored.claimed);
  assert.deepEqual(samples.proven, []);

  // The adapter below is independent of the sampler and forces the
  // ignored outcome on a second-generation claim, after the alarm fired.
  for (const { machine } of [old, next]) {
    let now = 5;
    const store = create(old.machine, first => {
      first.dispatchEvent(old.machine, "job", { kind: "Keep" });
      const [claim] = first.claimPendingOutbox("job", 0);
      assert.equal(claim.claimGen, 1);
    })(() => now);
    store.upgrade(machine);
    const runner = createRunner(machine, store, {
      execSend(claim) {
        assert.equal(claim.claimGen, 2);
        now += claim.timeoutMs;
        return { tag: "TimedOut" };
      },
    });
    const stats = await runner.pump("job");
    assert.equal(stats.timersFired, 1);
    assert.equal(stats.abandonedRecovered, 1);
    assert.equal(stats.intentsDispatched, 1);
    assert.equal(store.db.prepare("SELECT status FROM timers").get().status, "Fired");
    assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Settled");
    assert.equal(runner.getState("job").state.tag, "Waiting");
    assert.equal(runner.wake("job").kind, "Blocked");
    store.upgrade(next.machine);
    assert.equal(store.dispatchEvent(next.machine, "job", { kind: "Cancel" }).state.tag, "Done");
  }
});

test("a real handler cannot turn into an ignore or fallthrough on a live delivery", async t => {
  const { app, create } = fixture(t);
  const fallthrough = probe.replace("send Service.read(timeout: 1s)", "").replace("ignore Service.read::TimedOut", "");
  for (const [from, to, reason] of [
    [timer, probe, /strand Tick/],
    [reply, probe, /strand Service.read/],
    [probe, fallthrough, /strand Service.read/],
  ]) {
    const old = await app(from);
    for (const text of [to, v2(to)]) {
      const next = await app(text);
      assert.deepEqual(compare(old, next, "incompatible"), ["E0415"]);
      const store = create(old.machine)();
      assert.throws(() => store.upgrade(next.machine), reason);
      assert.throws(() => store.dispatchEvent(next.machine, "job", { kind: "Cancel" }), reason);
      assert.equal(store.getState("job").schemaVer, 1);
      assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Pending");
      assert.equal(store.db.prepare("SELECT status FROM timers").get().status, "Active");
    }
  }
});

test("a later handler supersedes an old ignore, even at the same schema version", async t => {
  const { app, create } = fixture(t);
  const previous = await app(probe), next = await app(reply);
  compare(previous, next, "compatible");
  const store = create(previous.machine)();
  store.upgrade(next.machine);
  assert.throws(() => store.upgrade(previous.machine), /strand Service.read/);
});

test("missing, stale or unrelated metadata cannot authorize an ignore at migration", async t => {
  const { app, create } = fixture(t);
  const old = await app(probe), next = await app(v2(probe));
  for (const damage of [
    "ALTER TABLE envelopes DROP COLUMN ignored_json",
    "UPDATE envelopes SET ver=ver+1",
    `UPDATE envelopes SET ignored_json='["other",1,1,"Waiting",["Tick","Service.read::TimedOut"]]'`,
    `UPDATE envelopes SET ignored_json='["job",1,1,"Other",["Tick","Service.read::TimedOut"]]'`,
    `UPDATE envelopes SET ignored_json='["job",1,1,"Waiting",["Tick","Service.read::Found"]]'`,
  ]) {
    const store = create(old.machine, first => first.db.exec(damage))();
    assert.throws(() => store.upgrade(next.machine), /strand Service.read/);
    assert.equal(store.getState("job").schemaVer, 1);
  }
  const previous = await app(reply), upgraded = await app(v2(reply));
  const legacy = create(previous.machine, first => first.db.exec("ALTER TABLE envelopes DROP COLUMN ignored_json"))();
  legacy.upgrade(previous.machine); // preserve legacy same-version timer behavior
  assert.equal(legacy.db.prepare("SELECT ignored_json FROM envelopes").get().ignored_json, null);
  assert.throws(() => legacy.upgrade(upgraded.machine), /strand Tick/);
});

test("a deferred caller can create the first bundle of ignorable work in replay", async t => {
  const { app, create } = fixture(t);
  const old = await app(probe.replace("states v1 { Waiting", "states v1 { Start Ready Waiting")
    .replace("init() => { send", `init() => enter Start
  state Start { defer Keep on Cancel => enter Ready }
  state Ready { ignore Cancel on Keep => { send`)
    .replace("enter Waiting }", "enter Waiting } }"));
  const store = create(old.machine, first => {
    assert.ok(first.dispatchEvent(old.machine, "job", { kind: "Keep" }).deferred);
    assert.equal(first.dispatchEvent(old.machine, "job", { kind: "Cancel" }).state.tag, "Waiting");
  })();
  store.upgrade(old.machine);
  assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Pending");
  assert.equal(store.db.prepare("SELECT status FROM timers").get().status, "Active");
});
