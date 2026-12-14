// Use the study's original SQLite scenarios and outcome assertions, changing
// only who decides to resume the newly opened Pi host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "gamma-wake-"));
const here = import.meta.dirname;
const gamma = resolve(here, "../../compiler/bin/gamma");
const env = { ...process.env };
delete env.OVERRIDE_SCHEDULER;
function run(exe, args) {
  const p = spawnSync(exe, args, { cwd: dir, env, encoding: "utf8", timeout: 20000 });
  assert.ifError(p.error);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  return p.stdout;
}

try {
  run(gamma, ["build", join(here, "wake.gamma"), "wake.ts", "--local"]);
  const { plan, active } = await import(join(dir, "wake.ts"));
  const sleeping = { pending: false, abandon: false, restarts: 0, limit: 1, blocked: false, migrationFailed: false };
  for (const [changes, expected] of [
    [{}, "Park"],
    [{ pending: true }, "Run"],
    [{ pending: true, restarts: 1, blocked: true, limit: 2 }, "Park"],
    [{ pending: true, restarts: 1, blocked: true }, "Fault"],
    [{ pending: true, blocked: true, migrationFailed: true }, "Report"],
    [{ abandon: true }, "Abandon"],
  ]) assert.equal(plan({ ...sleeping, ...changes }).tag, expected);
  assert.equal(active(true, plan(sleeping)), true);
  assert.equal(active(false, plan(sleeping)), false);
  console.log("Gamma cold-open decisions passed six controls");

  if (env.PI_STUDY || env.PI_ROOT) {
    assert.ok(env.PI_ROOT && env.PI_STUDY, "Set PI_ROOT and PI_STUDY together");
    env.PI_ROOT = resolve(env.PI_ROOT);
    const study = resolve(env.PI_STUDY, "03-experiments/04-scheduler-ownership-recovery");
    const file = join(study, "wake-liveness-repro.mjs");
    const baseline = run(process.execPath, [file]);
    assert.equal(baseline.match(/REPRODUCED/g)?.length, 4);
    console.log(baseline.trim());
    copyFileSync(join(study, "pi-full-loader.mjs"), join(dir, "pi-full-loader.mjs"));

    copyFileSync(join(here, "cold-open.mjs"), join(dir, "cold-open.mjs"));
    // Insert at the four existing resume sites, after the native wake assertions.
    const inspect = String.raw`
      const decision = await coldOpen(h2, CTX);
      console.log("Gamma", JSON.stringify(decision.plans));
      assert.ok(decision.wake.active, "no resume scheduled");
      h2.harness.resume();`;
    const original = readFileSync(file, "utf8");
    assert.equal(original.split("h2.harness.resume();").length, 5);
    const instrumented = 'import { coldOpen, controls } from "./cold-open.mjs";\n' + original
      .replace("return { harness, storage, wakes, reports };",
        "return { harness, storage, wakes, reports, limit: opts.settings?.restartLimit ?? 5 };")
      .replace("models: createModels(),", "models: createModels(), ...(opts.now ? { now: opts.now } : {}),")
      .replaceAll("h2.harness.resume();", inspect) +
      "\nawait controls({ CTX, ROOT_CONVERSATION_ID, defineTask, SleepSignal, HoldForever, openSqliteHarness, waitUntil, flush });";
    writeFileSync(join(dir, "guarded.mjs"), instrumented);
    const out = run(process.execPath, ["guarded.mjs"]);
    const plans = [...out.matchAll(/^Gamma (.*)$/gm)].map(m => JSON.parse(m[1]));
    assert.deepEqual(plans, [["Abandon"], ["Abandon", "Park"], ["Fault"], ["Report"]]);
    assert.equal(out.match(/REPRODUCED/g)?.length, 4);
    console.log("Gamma cold-open plans on real Pi tasks", plans);
    const observations = out.split("\n").filter(line => line.includes(" combined "));
    assert.equal(observations.length, 8);
    console.log(observations.join("\n"));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
