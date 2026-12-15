// Check the outer always at a transition after startup, including
// mixtures of predicates on the current state and obligations over time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";

const window = `module Window
version 1
event { Begin }
states v1 { Idle Busy terminal Done }
machine Window {
  init() => enter Idle
  state Idle { on Begin => enter Busy }
  state Busy after 1s => Elapsed {
    on Elapsed => enter Done
    ignore Begin
  }
}`;
const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "window.gamma");
  function run(...args) {
    const call = spawnSync(gamma, args, { encoding: "utf8", timeout: 60000 });
    assert.ifError(call.error);
    return call;
  }
  return {
    check(formula, expected, source = window) {
      writeFileSync(file, source + "\ncontract { liveness test: always (" + formula + ") }");
      const cli = run("verify", file, "--json", "--require", "Live_test");
      assert.match(cli.stdout, /^\{/, cli.stderr);
      const r = JSON.parse(cli.stdout);
      assert.equal(r.status, expected, formula + " " + JSON.stringify(r.diagnostics));
      assert.equal(cli.status, expected === "bounded" ? 0 : 1);
      assert.equal(r.claims[0].status, expected === "bounded" ? "bounded" : "violated");
      if (expected === "bounded") assert.equal(r.inputCoverage.progressChecks, 1);
      return r;
    },
    async build() {
      const path = join(dir, "window.ts");
      const cmd = run("build", file, path, "--runtime-import", import.meta.resolve("@gamma/runtime"));
      assert.equal(cmd.status, 0, cmd.stderr);
      return (await import(pathToFileURL(path).href)).windowMachine;
    },
  };
}

test("always applies at every state, including outside a leads-to clause", async t => {
  const { check, build } = fixture(t);
  const state = check("in Idle", "counterexample");
  assert.deepEqual(state.trace.map(s => s.state), ["Idle", "Busy"]);
  const m = await build();
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "window", nowMs: () => 100 });
  t.after(() => db.close());
  db.createInstance(m, "one", {});
  assert.equal(db.getState("one").state.tag, "Idle");
  assert.equal(db.dispatchEvent(m, "one", { kind: "Begin" }).state.tag, "Busy");
  for (const rule of [
    "in Idle && (in Busy ~> in Done)",
    "in Busy ==> (in Done ~> in Idle)",
    "(in Busy ~> in Done) && (in Idle ~> in Busy)",
  ]) {
    const result = check(rule, "counterexample");
    assert.ok(result.trace.length > 1);
  }
  for (const rule of [
    "in Busy ~> in Done",
    "(in Busy ~> in Done) && (in Idle || in Busy || in Done)",
    "in Busy ==> (in Busy ~> in Done)",
    "in Done ==> is_terminal",
  ]) check(rule, "bounded");
});
