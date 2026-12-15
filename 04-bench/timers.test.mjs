// Compare generated progress and reachability claims with the timers
// SQLite actually arms, cancels and retires. No wall-clock sleeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");
const source = `module Wake
version 1
event { Reset }
states v1 { Waiting terminal Done }
machine Wake() {
  init() => { enter Waiting }
  state Waiting after 30ms => Elapsed {
    on Reset => { enter Waiting }
    on Elapsed => { enter Done }
  }
}
contract { liveness eventually: always (in Waiting ~> is_terminal) }`;

async function fixture(t, code, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "gamma-clock-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "app.gamma"), code);
  const run = (...args) => {
    const p = spawnSync(gamma, args, { cwd, encoding: "utf8", timeout: 60000 });
    assert.ifError(p.error);
    return p;
  };
  const check = run("verify", "app.gamma", "--json", "--out", "model", ...(options.args ?? []));
  assert.match(check.stdout, /^\{/, check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(check.status, report.status === "bounded" ? 0 : 1);
  const build = run("build", "app.gamma", "app.ts", "--runtime-import", import.meta.resolve("@gamma/runtime"));
  assert.equal(build.status, 0, build.stderr);
  const { wakeMachine } = await import(pathToFileURL(join(cwd, "app.ts")).href);
  let now = 700;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(wakeMachine, store, { execEmit: assert.fail, execSend: assert.fail });
  runner.create("a", {});
  return { report, runner, store, advance(ms) { now += ms; },
    state: () => runner.getState("a").state.tag,
    timers: () => store.findDueTimers("a", Number.MAX_SAFE_INTEGER),
    model: () => readFileSync(join(cwd, "model", "Wake.tla"), "utf8") };
}

test("replacing a 30 ms timer every 29 ms can prevent progress, preserving it cannot", async t => {
  for (const reset of [true, false]) {
    const app = await fixture(t, reset ? source : source.replace("Reset => { enter", "Reset => { stay"));
    const { report, runner, timers, advance } = app;
    assert.equal(report.status, reset ? "counterexample" : "bounded", JSON.stringify(report.diagnostics));
    if (reset) {
      assert.equal(report.claims.find(c => c.status === "violated")?.name, "Live_eventually");
      assert.ok(report.trace.some(step => step.event === "Reset"));
      assert.equal(report.weakFairness.filter(f => f.includes("timerTurn")).length, 2);
    }
    const [original] = timers();
    assert.equal(original.dueAtMs, 730);
    for (let i = 1; i <= 100; i++) {
      advance(29);
      await runner.pump("a");
      if (!reset && i === 2) break;
      runner.dispatch("a", { kind: "Reset" });
      const [active] = timers();
      assert.equal(active.dueAtMs, reset ? 730 + i * 29 : 730);
      assert.equal(active.timerId === original.timerId, !reset);
    }
    assert.equal(app.state(), reset ? "Waiting" : "Done");
    if (reset) {
      const { n } = app.store.db.prepare("SELECT count(*) AS n FROM timers WHERE status='Cancelled'").get();
      assert.equal(n, 100);
      advance(30);
      assert.equal((await runner.pump("a")).timersFired, 1);
      assert.equal(app.state(), "Done");
    }
  }
});

test("a cancelled timer cannot create a witness in a different state", async t => {
  const program = source.replace("Waiting terminal", "Waiting Other terminal")
    .replace("Reset => { enter Waiting", "Reset => { enter Other")
    .replace("\n}\ncontract", "\n  state Other { on Reset => { stay Other } on Elapsed => { enter Done } }\n}\ncontract")
    .replace("liveness eventually: always (in Waiting ~> is_terminal)", "witness phantom: seen(Reset) && is_terminal");
  const app = await fixture(t, program);
  assert.equal(app.report.witnesses[0].status, "unreachable");
  assert.doesNotMatch(app.model(), /Step_Other_Elapsed/);
  const [old] = app.timers();
  app.runner.dispatch("a", { kind: "Reset" });
  app.advance(30);
  const stale = app.runner.dispatch("a", { kind: "Elapsed", timerId: old.timerId, payload: { at: 730 } });
  assert.equal(stale.accepted, false);
  assert.equal(app.state(), "Other");
  assert.deepEqual(app.timers(), []);
});

test("a one-shot timer is consumed by stay and ignore, but reentry can arm the next one", async t => {
  const alone = source.replace("event { Reset }", "").replace("on Reset => { enter Waiting }", "")
    .replace("liveness eventually: always (in Waiting ~> is_terminal)", "invariant stays: always (in Waiting)");
  for (const [reaction, repeats] of [
    ["on Elapsed => { stay Waiting }", false], ["ignore Elapsed", false],
    ["on Elapsed => { enter Waiting }", true],
  ]) {
    const app = await fixture(t, alone.replace("on Elapsed => { enter Done }", reaction));
    const { report } = app;
    assert.equal(report.status, repeats ? "bounded" : "counterexample", JSON.stringify(report.diagnostics));
    if (!repeats) {
      assert.ok(report.diagnostics.some(d => d.message.includes("Deadlock")));
      assert.ok(report.trace.some(s => s.event === "Elapsed"));
    }
    for (let i = 0; i < 3; i++) {
      app.advance(30);
      assert.equal((await app.runner.pump("a")).timersFired, Number(!i || repeats));
      assert.equal(app.timers().length, Number(repeats));
    }
  }
});

test("a deferred timer needs its own replay semantics", async t => {
  const app = await fixture(t, source.replace("on Elapsed => { enter Done }", "defer Elapsed"));
  assert.equal(app.report.status, "unverified");
  assert.equal(app.report.diagnostics[0].code, "E0817");
  app.advance(30);
  await app.runner.pump("a");
  assert.deepEqual(app.timers(), []);
  assert.equal(app.store.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n, 1);
});
