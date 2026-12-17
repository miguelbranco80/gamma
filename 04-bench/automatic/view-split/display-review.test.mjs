import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { displayProof } from "../../../compiler/bin/model/display-proof.mjs";
import { fixture, gamma } from "../choice-cases.mjs";

const before = `module Desk
version 1
event { Confirm }
states v1 { Waiting terminal Returned(String) }
machine Desk {
  init() => enter Waiting
  state Waiting { on Confirm => enter Returned("blue") }
}
view v1 -> String { Waiting => "pending" Returned(note) => "done" }`;
const after = before.replace('"blue"', '"red"');

function review(t, a, b, status, brief = true) {
  const old = fixture(t, a), next = fixture(t, b);
  const out = join(next.dir, "audit");
  const run = spawnSync(gamma, ["review", old.file, next.file, "--out", out, ...(brief ? ["--brief"] : [])],
    { encoding: "utf8", timeout: 90_000 });
  assert.ifError(run.error);
  assert.equal(run.status, status === "preserved" ? 0 : status === "unverified" ? 2 : 1, run.stdout + run.stderr);
  const report = JSON.parse(readFileSync(join(out, "report.json")));
  assert.equal(report.status, status, run.stdout);
  assert(run.stdout.startsWith(status.toUpperCase() + " "));
  return { ...report, text: run.stdout };
}

test("show a narrower fact without promoting the release or replacing independent evidence", t => {
  const { files, evidence: e, text } = review(t, before, after, "unverified", false);
  assert.equal(e.proof.status, "unverified");
  assert.deepEqual(e.proof.proven, []);
  assert.equal(e.search.status, "sampled");
  const d = e.displayProof;
  assert.equal(d.status, "proved");
  assert.deepEqual(d.proven, ["freshDisplayEquivalence"]);
  assert.deepEqual(d.views, ["v1"]);
  assert.deepEqual(d.omittedTerminalValues, ["Returned"]);
  assert.equal(d.before, e.previousExecutions.program.digest);
  assert.equal(d.after, e.currentExecutions.program.digest);
  assert.match(text, /Proved equal declared views, completion status, ordered outputs and guards/);
  assert.match(text, /Acknowledgments and getState\(\) can expose different state/);
  assert.match(text, /Terminal data outside the proof · Returned/);
  assert.doesNotMatch(text, /result\.value|"blue"|"red"/);
  for (const which of ["currentInduction", "proof", "search"]) {
    const tampered = structuredClone(e);
    (which === "currentInduction" ? tampered[which] : tampered[which].before).digest = "stale";
    assert.match(displayProof(gamma, files, tampered).reason, /Build changed/);
  }
  assert.equal(displayProof(gamma, files, { ...e, search: { ...e.search, enforcement: "excluded" } }), undefined);
  assert.equal(displayProof(gamma, files, { ...e, sourceReplay: { change: { path: "views.v1" } } }), undefined);
});

test("the release verdict still distinguishes preserved, changed, incompatible and failed programs", t => {
  const same = review(t, before, before, "preserved");
  assert.deepEqual(same.evidence.proof.proven, ["freshDecisionEquivalence"]);
  assert.equal(same.evidence.displayProof, undefined);
  const visible = s => s.replace('=> "done"', "=> note");
  const changed = review(t, visible(before), visible(after), "changed");
  assert.equal(changed.evidence.search.change.path, "views.v1");
  assert.equal(changed.evidence.displayProof, undefined);
  const renamed = review(t, before, after.replaceAll("Waiting", "Queued"), "incompatible");
  assert.deepEqual(renamed.evidence.displayProof.pairs, [["Waiting", "Queued"]]);
  assert.match(renamed.text, /No upgrade guarantee/);
  const assume = x => '\ncontract { assumes trusted: "' + x + '" }';
  const edited = review(t, before + assume("old"), after + assume("new"), "review");
  assert.match(edited.text, /Assumption changed/);
  assert.match(edited.text, /Proved equal declared views/);
  const fails = s => s.replace("-> String", "-> Int").replace('=> "pending"', "=> 0").replace('=> "done"', "=> 1 / 0");
  const broken = review(t, fails(before), fails(after), "failed");
  assert.match(broken.text, /division by zero/);
  assert.equal(broken.evidence.displayProof, undefined);
});

test("a self-entry can preserve views while the release stays in review", t => {
  const a = before.replace("event { Confirm }", "event { Confirm { who: String } }")
    .replace("machine Desk {", "machine Desk(owner: String) {")
    .replace('on Confirm => enter Returned("blue")',
      'on Confirm(c) => { if c.who == owner { stay Waiting } else { enter Returned("blue") } }');
  const result = review(t, a, a.replace("stay Waiting", "enter Waiting"), "review");
  assert.equal(result.evidence.proof.status, "unverified");
  const proof = result.evidence.displayProof;
  assert.equal(proof.status, "proved");
  assert.deepEqual(proof.omittedEntryFlags, ["Waiting on Confirm · stay → enter"]);
  assert.match(result.text, /Waiting on Confirm · stay → enter/);
  assert.match(result.text, /entry flags.*may differ/);
});
