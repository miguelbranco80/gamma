// Requires the prepared durable-workflow-demo, no live model or provider.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

assert.ok(process.env.PI_DEMO, "Set PI_DEMO to the prepared durable-workflow-demo checkout");
const demo = resolve(process.env.PI_DEMO);
const tmp = mkdtempSync(join(tmpdir(), "pi-proof-"));
const fixture = "02-experiments/01-scripted-recovery/proof.ts";
const source = readFileSync(join(demo, fixture), "utf8");

function edit(code, old, replacement) {
  assert.equal(code.split(old).length, 2, "Expected the pinned demo source at " + old);
  return code.replace(old, replacement);
}

function trial(engine, cut, plain = false) {
  const output = mkdtempSync(join(tmp, engine));
  const file = cut ? join(tmp, fixture) : join(demo, fixture);
  function launch(phase, kill) {
    const p = spawnSync(process.execPath, ["--conditions=source", file, phase, engine, output],
      { cwd: tmp, encoding: "utf8", timeout: 30000, env: { ...process.env, CUT: cut } });
    assert.ifError(p.error);
    if (phase === "recover" && plain) {
      // Original one-effect assertion must fail for the unkeyed recipient.
      assert.equal(p.status, 1);
      assert.match(p.stderr, /AssertionError[\s\S]*2 !== 1/);
      return;
    }
    assert.equal(p.signal ?? p.status, kill ? "SIGKILL" : 0, p.stdout + p.stderr);
    if (phase === "start") assert.match(p.stdout, /READY:/);
    if (!kill) assert.match(p.stdout, /PASS/);
  }
  const rows = name => readFileSync(join(output, name + ".jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const after = () => rows("effects").filter(r => r.text === "after:ONE,TWO");
  launch("start", true);
  launch("resume", Boolean(cut));
  if (cut) {
    assert.equal(after().length, cut === "before" ? 0 : 1);
    launch("recover", false);
  }
  const calls = rows("record-invocations");
  const result = rows("effects").map(r => r.childId ? "child" : r.text);
  const expected = ["before", "child", "after:ONE,TWO"];
  if (plain) expected.push("after:ONE,TWO");
  assert.deepEqual(result, expected);
  assert.equal(calls.length, cut ? 3 : 2);
  assert.ok(calls.slice(1).every(r => r.taskId === after()[0].taskId && r.text === "after:ONE,TWO"));
  console.log(engine, plain ? "after, unkeyed" : cut || "original", "final calls", calls.length - 1, "final effects", after().length);
}

try {
  for (const part of ["pi", "djs", "node_modules"]) symlinkSync(join(demo, part), join(tmp, part), "dir");
  mkdirSync(join(tmp, "02-experiments/01-scripted-recovery"), { recursive: true });
  const launcher = "02-experiments/djs-launcher.ts";
  copyFileSync(join(demo, launcher), join(tmp, launcher));
  // Add a second kill, then reopen without delivering approval twice.
  // The original checks for one child and one of each effect still run.
  const save = "if (!rows.some(r => r.taskId === api.taskId)) log({ text, taskId: api.taskId });";
  const kill = 'if (mode === "resume" && text.startsWith("after:") && process.env.CUT === ';
  let changed = edit(source, save, kill + '"before") process.kill(process.pid,"SIGKILL");\n' +
    save + "\n" + kill + '"after") process.kill(process.pid,"SIGKILL");');
  changed = edit(changed, "assert.equal(await harness.signal", 'if (mode === "resume") assert.equal(await harness.signal');
  changed = edit(changed, '["before","after:ONE,TWO"]', '["before","after:ONE,TWO","after:ONE,TWO"]');
  writeFileSync(join(tmp, fixture), changed);
  for (const engine of ["quickjs", "djs"]) for (const cut of ["", "before", "after"]) trial(engine, cut);
  writeFileSync(join(tmp, fixture), edit(changed, save, "log({ text, taskId: api.taskId });"));
  for (const engine of ["quickjs", "djs"]) trial(engine, "after", true);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
