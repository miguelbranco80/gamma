// These hosts use the real crash worker, runner, and temporary SQLite files.
// Only the test copies change. Their normal recovery checks must still pass.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { recoveryEquations, printRecoveryEquations } from "../../compiler/bin/model/outgoing-recovery.mjs";
import { invoke, stripped } from "./bare.mjs";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root,"compiler/bin/gamma");
const payout = stripped("04-bench/exp2-payout/intro/payout.gamma");

function scratch(t, code = payout) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-recovery-equations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  writeFileSync(file, code);
  return { dir, file };
}

function sample(file) {
  const result = invoke(root,gamma,["recover",file,"--json"]);
  assert.equal(result.status, 0, result.stdout.slice(-500) + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "sampled", report.message);
  const proof = sourceFacts(gamma,file);
  return { report, proof, audit: recoveryEquations(proof,report) };
}

function changedHost(t, path, original, changed) {
  const { dir, file } = scratch(t);
  for (const path of ["compiler/bin","runtime/src"]) cpSync(join(root,path), join(dir,path), { recursive: true });
  const target = join(dir,path), text = readFileSync(target,"utf8");
  assert.equal(text.split(original).length, 2);
  writeFileSync(target, text.replace(original,changed));
  const result = invoke(dir,process.execPath,["compiler/bin/recover.mjs",gamma,file,"--json"]);
  assert.equal(result.status, 1, result.stdout.slice(-500) + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "failed", report.message);
  assert.equal(report.bodies.status, "disagreement");
  const proof = sourceFacts(gamma,file);
  const audit = recoveryEquations(proof,report);
  assert.equal(audit.status, "disagreement", audit.error);
  assert.equal(report.bodies.firstMismatch.boundary,audit.firstMismatch.boundary);
  return { dir, file, report, audit, first: audit.firstMismatch, where: report.cases[audit.firstMismatch.caseIndex] };
}

test("review audits only same-build observations and uses the case arguments as the independent start", t => {
  const { dir, file } = scratch(t);
  const p = invoke(dir,gamma,["review",file,"--recover","--json"]);
  assert.equal(p.status, 0, p.stderr);
  const { evidence: { currentInduction: proof, recovery: r, recoveryEquations: a } } = JSON.parse(p.stdout);
  assert.equal(a.status, "sampled");
  assert.ok(a.comparisons > 0 && a.observations.outbox.before && a.observations.adapter.after && a.observations.recipient.after);
  assert.deepEqual(a.notObserved, []);
  assert.equal(recoveryEquations({ ...proof, digest: "1".repeat(64) },r).status, "unverified");
  const stale = structuredClone(proof);
  stale.outgoing.proof.requires = "2".repeat(64);
  assert.equal(recoveryEquations(stale,r).status, "unverified");
  const wrong = structuredClone(r);
  wrong.cases[0].args = { id: "not-an-original-start", cents: 555 };
  assert.equal(recoveryEquations(proof,wrong).status, "unverified");
  assert.equal(recoveryEquations(proof,{ ...r, status: "failed" }), undefined);
  assert.equal(recoveryEquations({ ...proof, status: "contradicted" },r), undefined);
});

test("an altered amount at persistence already disagrees before delivery", t => {
  const { first, where } = changedHost(t, "runtime/src/sqlite-store.ts", "JSON.stringify(cmd.payload ?? null)",
    'JSON.stringify(cmd.kind === "Bank.pay" ? { ...cmd.payload, cents: cmd.payload.cents + 1 } : cmd.payload ?? null)');
  assert.equal(where.cut, "created");
  assert.equal(first.boundary, "outbox");
  assert.equal(first.outcomeIndex, undefined);
  assert.equal(first.operation, "Bank.pay");
  assert.equal(first.fact.a, "sent.cents");
  assert.equal(first.left, where.saved.work[first.workIndex].payload.cents);
  assert.equal(first.right, where.args.cents);
  assert.equal(first.left, first.right + 1);
});

test("an adapter receiving the wrong ID only on reboot disagrees with the unchanged start", t => {
  const { dir, file, report, audit, first, where } = changedHost(t, "runtime/src/runner.ts", "effects.execSend(structuredClone(claim))",
    'effects.execSend(structuredClone(store.bootId === "second" && claim.kind === "Bank.pay" ? ' +
    '{ ...claim, payload: { ...claim.payload, id: "other" } } : claim))');
  const step = where.recovery.outcomes[first.outcomeIndex].trace[first.stepIndex];
  assert.equal(where.saved.work[0].payload.id, where.args.id);
  assert.equal(step.send, "Bank.pay");
  assert.equal(step.payload.id, "other");
  assert.deepEqual([first.boundary,first.fact.a,first.left,first.right], ["adapter","sent.id","other",where.args.id]);
  // Feed the actual worker's report to the top-level review. Only
  // recovery saw this modified runner. Ordinary decisions still agree.
  symlinkSync(gamma,join(dir,"real"));
  const proxy = join(dir,"proxy");
  writeFileSync(join(dir,"recovery.json"),JSON.stringify(report));
  writeFileSync(proxy, '#!/bin/sh\nif [ "$1" = recover ]; then cat recovery.json; exit 1; fi\nexec ./real "$@"\n', { mode: 0o755 });
  const check = invoke(dir,process.execPath,[join(root,"compiler/bin/review.mjs"),proxy,file,"--recover","--json"]);
  const r = JSON.parse(check.stdout);
  assert.equal(check.status, 1);
  assert.equal(r.status, "failed");
  assert.equal(r.evidence.currentExecutions.status, "sampled");
  assert.deepEqual(r.evidence.recoveryEquations, JSON.parse(JSON.stringify(audit)));
  const lines = [];
  printRecoveryEquations(audit, (...args) => lines.push(args.join(" ")));
  assert.match(lines.join("\n"), /adapter after restart.*\n.*Bank\.pay.*sent\.id = start\.id/);
});

test("the simulated recipient can also persist a different amount from the observed argument", t => {
  const { first, where } = changedHost(t, "compiler/bin/model/recovery.mjs", "const repeat = !readonly && peer.accept(claim);",
    'const repeat = !readonly && peer.accept(restart?.cut === "created" && kind === "Bank.pay" ? ' +
    '{ ...claim, payload: { ...payload, cents: payload.cents + 1 } } : claim);');
  const leaf = where.recovery.outcomes[first.outcomeIndex];
  assert.equal(first.boundary, "recipient");
  assert.equal(leaf.trace.find(s => s.send === "Bank.pay").payload.cents, where.args.cents);
  assert.equal(leaf.writes[first.writeIndex].payload.cents, where.args.cents + 1);
});

test("when the program itself adds a cent the new equation matches, regardless of intent", t => {
  const { file } = scratch(t,payout.replace("send Bank.pay(id, cents,", "send Bank.pay(id, cents + 1,"));
  const { proof, audit, report } = sample(file);
  const row = proof.outgoing.rows.find(r => r.operation === "Bank.pay");
  assert.ok(row.facts.some(f => f.a === "sent.cents" && f.b === "start.cents" && f.shift === 1));
  const c = report.cases.find(c => c.cut === "after-write");
  assert.equal(c.saved.writes[0].payload.cents, c.args.cents + 1);
  assert.equal(audit.status, "sampled", audit.error);
  assert.ok(audit.observations.recipient.after);
});

test("lane-specific claims stay separate when a recipient record only names a shared method", t => {
  const { file } = scratch(t,`module Choices
version 1
external Desk { send issue(id: String, timeout: Duration) -> Issued | TimedOut | UncertainCrash lanes(left,right) }
states v1 { Waiting Second terminal Done }
machine Choices(a: String, b: String) uses Desk {
  init() => { send Desk.issue.left(a, timeout: 1s) enter Waiting }
  state Waiting {
    on Desk.issue.left::{Issued | TimedOut | UncertainCrash} => {
      send Desk.issue.right(b, timeout: 1s)
      enter Second
    }
  }
  state Second { on Desk.issue.right::{Issued | TimedOut | UncertainCrash} => enter Done }
}`);
  const { audit, proof, report } = sample(file);
  assert.equal(audit.status, "sampled", audit.error);
  assert.ok(audit.unattributed && audit.observations.adapter.before);
  assert.deepEqual(audit.observations.recipient, { before: 0, after: 0 });
  const c = report.cases.find(c => c.cut === "before-write" && c.kind === "Desk.issue.right");
  assert.notEqual(c.args.a, c.args.b);
  c.interrupted.payload.id = c.args.a;
  const miss = recoveryEquations(proof,report).firstMismatch;
  assert.equal(miss.interrupted, true);
  assert.equal(miss.fact.b, "start.b");
});

test("the selected task owns its queued local request but cannot claim the Writer's samples", t => {
  const { dir, file } = scratch(t,stripped("04-bench/exp4-payments/payout-v2.gamma"));
  for (const name of ["writer","protocol"]) {
    writeFileSync(join(dir,name + ".gamma"),stripped("04-bench/exp4-payments/" + name + ".gamma"));
  }
  const { audit, proof, report } = sample(file);
  assert.equal(audit.status, "sampled", audit.error);
  assert.equal(audit.role, "task");
  assert.ok(audit.observations.local.before && audit.observations.local.after && audit.observations.outbox.after);
  assert.deepEqual(audit.observations.recipient, { before: 0, after: 0 });
  const peer = sourceFacts(gamma,join(dir,"writer.gamma"));
  assert.equal(recoveryEquations(peer,report).status, "unverified");
  const c = report.cases.find(c => c.cut === "assigned");
  c.saved.local[0].subject.payment.net++;
  const miss = recoveryEquations(proof,report).firstMismatch;
  assert.equal(miss.boundary, "local");
  assert.equal(miss.operation, "Ledger.record");
  assert.ok(miss.fact.plus);
});
