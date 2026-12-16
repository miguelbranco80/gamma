// Neither the ordinary finite arguments nor a reply from a different
// recovery branch can substitute for the input which produced an order.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { recoveryRequestLimits } from "../../compiler/bin/model/request-limit-recovery.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

test("corroborate the inferred limits on guided replies and across cold restarts", async t => {
  const dir = mkdtempSync(join(tmpdir(),"gamma-move-replay-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const source = join(dir,"app.gamma");
  copyFileSync(join(import.meta.dirname,"../auto-holdout/supply/app.gamma"),source);
  const run = invoke(dir,gamma,["review","app.gamma","--recover","--out","evidence"]);
  assert.equal(run.status,0,run.stdout + run.stderr);
  const { evidence:e } = JSON.parse(readFileSync(join(dir,"evidence/report.json")));
  const { currentInduction:p, currentAnswers:answers, currentExecutions:x, recovery:r } = e;
  assert.equal(x.status,"sampled");
  assert.equal(x.explored.replyPaths.completed,x.explored.replyPaths.available);
  assert.ok(x.explored.induction.requestLimits > 0);
  const replay = hints => crosscheck(gamma,source,join(dir,"evidence/current"),undefined,hints,
    undefined,undefined,answers);
  const bad = structuredClone(p);
  bad.requestLimits.rows[0].facts.find(f => f.factor).factor = 5;
  const trial = await replay(bad);
  assert.equal(trial.status,"disagreement",trial.error);
  const d = trial.disagreement;
  assert.equal(d.target,"Pool.move");
  assert.equal(d.replayed,true);
  assert.equal(d.trace.at(-1).event.kind,"Scan");
  assert.notEqual(d.left % 5,0);
  const matched = recoveryRequestLimits(p,r);
  assert.equal(matched.status,"sampled",matched.error);
  assert.ok(matched.before > 0 && matched.after > 0);
  assert.equal(matched.skippedFacts,0);
  assert.equal(recoveryRequestLimits(bad,r).status,"disagreement");
  assert.equal(recoveryRequestLimits({ ...p,digest:"0".repeat(64) },r).status,"unverified");
  const caseIndex = r.cases.findIndex(c => c.cut === "before-input-commit" && c.kind === "Scan");
  const changed = structuredClone(r), c = changed.cases[caseIndex];
  c.args.order.maximum++;
  assert.match(recoveryRequestLimits(p,changed).error,/original recovery input/);
  c.args.order.maximum--;
  // Corrupt a copy of the saved evidence. An orphaned answer is unusable.
  // Altering both records together should contradict the reserve only when
  // this case resumes and the scan actually queues a move.
  c.prefix.find(t => t.event === "Pool.stock::Counted").answer.crates = 8;
  assert.match(recoveryRequestLimits(p,changed).error,/adapter answer/);
  c.prefix.find(t => t.send === "Pool.stock").reply.value.crates = 8;
  const result = recoveryRequestLimits(p,changed);
  assert.equal(result.status,"disagreement");
  assert.equal(result.firstMismatch.caseIndex,caseIndex);
  assert.ok(Number.isInteger(result.firstMismatch.outcomeIndex));
  assert.equal(result.firstMismatch.fact.event,"Pool.stock::Counted");
  assert.equal(result.firstMismatch.right,8);
  assert.equal(result.firstMismatch.target,"Pool.move");
});
