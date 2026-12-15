// Isolate what can be detected *before* a recipient sees a command.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContractError } from "../../runtime/src/index.ts";
import { compile, gamma, policies, subjects } from "./programs.mjs";

const required = {
  intro: ["Inv_no_blind_retry", "Reach_recovered"],
  pi: ["Inv_approved", "Inv_delay_fired", "Inv_no_replay", "Inv_has_receipt", "Live_settles", "Reach_available", "Reach_recovered"],
  once: ["Inv_no_second_payment", "Reach_paid", "Reach_recovered"],
};

function verify(dir, policy, violation, lastEvent) {
  const file = policy + ".policy";
  writeFileSync(join(dir, file), policies[policy]);
  const report = JSON.parse(gamma(dir, ["verify", "main.gamma", "--policy", file,
    ...required[policy].flatMap(key => ["--require", key]), "--out", policy, "--json"], violation ? 1 : 0));
  assert.ok(report.distinctStates > 0);
  if (violation) {
    assert.equal(report.status, "counterexample");
    assert.ok(report.claims.some(c => c.name === violation && c.status === "violated" && c.file === file));
    assert.equal(report.trace.at(-1).event, lastEvent);
  } else {
    assert.equal(report.status, "bounded");
    for (const key of required[policy]) {
      if (key.startsWith("Reach_")) assert.ok(report.witnesses.some(w => w.name === key && w.status === "reached" && w.trace.length));
      else assert.ok(report.claims.some(c => c.name === key && c.status === "bounded"));
    }
  }
  return { policy, result: violation ?? "bounded", states: report.distinctStates,
    controls: report.runtimeOnly.map(r => [r.name, r.target]), trace: report.trace.map(t => t.event) };
}

// Drive the concrete client only as far as needed to see which requests
// cross the adapter boundary. No real bank, state edits or forced replies.
async function exercise(file, name) {
  const { createPayout } = await import(file);
  const sends = [];
  const client = createPayout({ db: ":memory:", externals: { Bank: {
    async pay(request) {
      sends.push(["pay", request.id, request.cents]);
      return name === "wrongLookup" ? { tag: "TimedOut" } : { tag: "Posted", value: "r" };
    },
    async lookup(request) { sends.push(["lookup", request.id]); return { tag: "Missing" }; },
  } } });
  let failed;
  try {
    try {
      client.create("job", { id: "case-1", cents: 4200 });
      await client.runner.pumpUntilQuiescent("job", 3);
    } catch (e) {
      assert.ok(e instanceof ContractError, String(e));
      failed = e.message;
    }
    const tag = client.get("job")?.state.tag ?? null;
    const correct = ["pay", "case-1", 4200];
    if (name === "wrongGuarded" || name === "wrongAmount") {
      assert.match(failed ?? "", /^Contract original_payment failed on Bank.pay /);
      assert.equal(tag, null);
      assert.deepEqual(sends, []);
    } else if (name === "wrongLookup") {
      assert.match(failed ?? "", /^Contract original_lookup failed on Bank.lookup /);
      assert.equal(tag, "Paying");
      assert.deepEqual(sends, [correct]);
    } else {
      assert.equal(failed, undefined);
      assert.equal(tag, "Paid");
      assert.deepEqual(sends, name === "wrongId" ? [["pay", "other", 4200]] :
        name === "repeatPosted" ? [correct, correct] : [correct]);
    }
    return { tag, sends, failed: failed ?? null };
  } finally { await client.close(); }
}

const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-decisions-"));
if (process.argv[2]) mkdirSync(out);
try {
  const results = {};
  for (const name of Object.keys(subjects)) {
    const dir = join(out, name);
    const binding = compile(dir, name);
    const pi = name === "proposal" || name === "repeatFinish";
    const first = name === "repeatFinish" ? verify(dir, "pi", "Inv_no_replay", "Tools.finish::UncertainCrash") :
      name === "retry" ? verify(dir, "intro", "Inv_no_blind_retry", "Bank.pay::UncertainCrash") :
      verify(dir, pi ? "pi" : "intro");
    const models = [first];
    if (name === "guarded") models.push(verify(dir, "once"));
    if (name === "repeatPosted") models.push(verify(dir, "once", "Inv_no_second_payment", "Bank.pay::Posted"));
    for (const m of models) {
      const guards = pi || name === "payout" || name === "wrongId" ? [] :
        [["original_payment", "Bank.pay"], ["original_lookup", "Bank.lookup"]];
      assert.deepEqual(m.controls, guards);
    }
    const client = pi ? null : await exercise(binding, name);
    results[name] = { models, client };
    console.log(name, models.map(m => m.result).join(", "), client?.failed ?? client?.sends ?? "");
  }
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2) + "\n");
} finally {
  if (!process.argv[2]) rmSync(out, { recursive: true, force: true });
}
