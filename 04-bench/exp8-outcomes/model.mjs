import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTlc, tlcSummary } from "../../compiler/tlc.mjs";
import { inputs, sample } from "./frames.mjs";
import { compileSource, subjects } from "./programs.mjs";

const here = import.meta.dirname;
const jar = resolve(process.env.TLC_JAR ?? join(here, "../../tools/tla2tools.jar"));
const model = readFileSync(join(here, "Outcome.tla.in"), "utf8");
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-outcome-model-"));
if (process.argv[2]) mkdirSync(out);
const json = data => JSON.stringify(data, null, 2) + "\n";
const results = [];
const built = new Set();
const fixed = subjects.payout.replace("send Bank.pay(id, cents", 'send Bank.pay("case-1", cents');
const wrongReceipt = subjects.payout.replace("enter Paid(receipt)", 'enter Paid("another-receipt")');
assert.notEqual(fixed, subjects.payout);
assert.notEqual(wrongReceipt, subjects.payout);
const sources = { ...subjects, fixedFirst: fixed, fixedNext: fixed, wrongReceipt };

async function test(subject, behavior = "plain", failure) {
  const dir = join(out, subject);
  if (!built.has(subject)) {
    const paymentId = subject === "fixedNext" ? "case-2" : "case-1";
    const binding = await import(compileSource(dir, sources[subject]));
    const frames = sample(binding.proposalMachine ?? binding.payoutMachine, paymentId);
    writeFileSync(join(dir, "frames.json"), json(frames));
    const source = model.replace("@INPUTS@", inputs(frames, !!binding.proposalMachine, paymentId));
    writeFileSync(join(dir, "Outcome.tla"), source);
    built.add(subject);
  }

  function run(witness) {
    const file = behavior + (witness ? "-" + witness : "");
    const claims = witness ? [witness] : ["Once", "Authorized", "Honest"];
    const cfg = ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE", "CONSTANT Behavior = " + JSON.stringify(behavior),
      ...claims.map(key => "INVARIANT " + key)];
    writeFileSync(join(dir, file + ".cfg"), cfg.join("\n") + "\n");
    const p = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-cleanup",
      "-config", file + ".cfg", "Outcome.tla"], { cwd: dir, encoding: "utf8", timeout: 45000 });
    assert.ifError(p.error);
    const log = p.stdout + p.stderr;
    writeFileSync(join(dir, file + ".log"), log);
    const { states, success } = tlcSummary(log, p.status);
    const violation = witness ?? failure;
    let actions = [];
    if (violation) {
      assert.ok(!success && p.status > 0 && states > 0 && log.includes("Invariant " + violation + " is violated."), log);
      actions = [...log.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1]);
      assert.ok(actions.length > 1, log);
    } else assert.ok(success, log);
    results.push({ subject, behavior, file, states, result: violation ?? "bounded", actions });
    console.log(subject, file, states, violation ?? "bounded", actions.join(" "));
  }
  run();
  if (!failure) {
    run("NoRecovery");
    if (subject === "payout" || subject === "proposal") run("NoLateReview");
  }
}

try {
  await test("payout");
  await test("proposal");
  await test("wrongId", "plain", "Authorized");
  await test("wrongReceipt", "plain", "Honest");
  await test("repeatFinish", "plain", "Once");
  await test("retry", "plain", "Once");
  await test("repeatPosted", "plain", "Once");
  await test("payout", "rewrite", "Authorized");
  await test("payout", "twice", "Once");
  await test("payout", "fiction", "Honest");
  await test("proposal", "twice", "Once");
  await test("repeatFinish", "keyed");
  await test("retry", "keyed");
  await test("fixedFirst");
  await test("fixedNext", "plain", "Authorized");
  writeFileSync(join(out, "results.json"), json(results));
} finally {
  if (!process.argv[2]) rmSync(out, { recursive: true, force: true });
}
