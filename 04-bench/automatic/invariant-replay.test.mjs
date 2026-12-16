// Compare the public reports to ordinary generated clients and fresh SQLite
// histories. No model path supplies the expected result or the inputs below.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ContractError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { checkViolation } from "../../compiler/bin/model/invariant-replay.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const intro = readFileSync(join(import.meta.dirname, "../exp2-payout/intro/payout.gamma"), "utf8");
const choice = `module Choice
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
event { Finish }
states v1 { Waiting terminal Impossible terminal Done }
machine Choice(n: Int) {
  init() => { if never(n) { enter Impossible } else { enter Waiting } }
  state Waiting { on Finish => enter Done }
}
view v1 -> String { Waiting => "pending" Impossible | Done => "done" }`;

function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-invariants-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const save = (name, code, mode) => writeFileSync(join(dir, name), code, { mode });
  save("test.gamma", source);
  function run(command, args = [], env = process.env, status = 1) {
    const r = spawnSync(gamma, [command, "test.gamma", ...args, "--json"],
      { cwd:dir, env, encoding:"utf8", timeout:120000, maxBuffer:32<<20 });
    assert.ifError(r.error);
    assert.equal(r.status, status, r.stderr + r.stdout.slice(0, 500));
    return JSON.parse(r.stdout);
  }
  const build = (file = "test.gamma") => compile(gamma, join(dir, file));
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"independent", nowMs:()=>0 });
  t.after(() => db.close());
  return { dir, save, run, build, db };
}

function failed(report) {
  assert.equal(report.status, "counterexample", JSON.stringify(report.diagnostics));
  assert.deepEqual(report.diagnostics.map(d => d.code), ["E0807"]);
  const [claim] = report.claims;
  assert.equal(claim.status, "violated");
  return claim.execution;
}

test("a failed invariant stays blocking beside an equivalence proof and a confirmed receipt", async t => {
  const { dir, save, run, build, db } = setup(t, intro);
  save("candidate.gamma", intro + `
contract {
  invariant no_receipt: always (in Paid ==> in Paying)
  invariant later: always (in Paid ==> is_terminal)
  witness recovered: in Paid
}`);
  const r = run("review", ["candidate.gamma", "--out", "review"]);
  assert.equal(r.status, "failed", r.error);
  assert.equal(r.error, undefined);
  assert.equal(r.evidence.proof.status, "proved");
  const c = r.evidence.currentContract;
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "review/currentContract/report.json"))), c);
  const x = failed(c);
  assert.equal(x.status, "replayed");
  assert.equal(x.proof.holds, false);
  assert.deepEqual(x.term, ["implies", ["state","Paid"], ["state","Paying"]]);
  assert.deepEqual(x.proof.atoms.map(a => a.holds), [true,false]);
  assert.equal(c.claims[1].execution, undefined);
  assert.equal(c.witnesses[0].status, "unverified");
  assert.equal(c.witnesses[0].execution, undefined);
  const { digest, bindings:{ payoutMachine:m } } = await build("candidate.gamma");
  assert.equal(x.digest, digest);
  db.createInstance(m, "order", { id:"parcel", cents:42 });
  const [claim] = db.claimPendingOutbox("order", 0, m.protocol.command);
  assert.equal(claim.kind, "Bank.pay");
  db.dispatchEvent(m, "order", { kind:"Bank.pay::Posted", payload:"receipt", attemptId:claim.attemptId, claimGen:claim.claimGen });
  assert.equal(db.getState("order").state.tag, "Paid");
  assert.equal(x.observed.state, "Paid");
  assert.deepEqual(x.inputs.slice(1).map(i => i.event.kind), ["Bank.pay::Posted"]);
  assert.deepEqual(x.rows.map(row => row.status), ["Settled"]);
  checkViolation(c, digest);
  assert.equal(c.claims[0].sourceCheck.status, "not-excluded");
  for (const change of [
    s => { s.digest = "0".repeat(64); },
    s => { s.status = "all-excluded"; },
    s => { s.excludedStates.push("Paid"); },
    s => { s.proofExclusions.push("Paying"); },
  ]) {
    const edited = structuredClone(c);
    change(edited.claims[0].sourceCheck);
    assert.throws(() => checkViolation(edited, digest));
  }
  for (const change of [
    y => { y.proof.holds = true; },
    y => { y.summary = "a different claim"; },
    y => { y.term = ["not",["not",y.term]]; },
    y => { y.digest = "0".repeat(64); },
    y => { y.observed.trace[1].event = "Bank.pay::TimedOut"; },
    y => { y.observed.state = "Paying"; },
    y => { y.inputs[1].event.payload = "other"; },
    y => { y.rows[0].status = "Pending"; },
  ]) {
    const edited = structuredClone(c);
    change(edited.claims[0].execution);
    assert.throws(() => checkViolation(edited, digest));
  }
});

test("an impossible model branch and a different violation of a public policy stay distinct", async t => {
  const { save, run, build, db } = setup(t, choice + "\ncontract { invariant private_state: always (!in Impossible) }");
  const r = run("review");
  assert.equal(r.status, "failed", r.error);
  const c = r.evidence.currentContract;
  assert.equal(c.trace[0].state, "Impossible");
  const miss = failed(c);
  assert.equal(miss.status, "unreplayed");
  assert.equal(miss.proof, undefined);
  assert.equal(c.claims[0].sourceCheck.status, "all-excluded");
  assert.deepEqual(c.claims[0].sourceCheck.excludedStates, ["Impossible"]);
  assert.match(miss.summary, /cannot reach Impossible.*model check still failed/);
  assert.match(brief(r),/cannot reach Impossible.*model check still failed/);
  save("test.gamma", choice);
  save("owner.policy", 'contract { invariant waiting: always (view(v1) == "pending") }');
  const policy = run("verify", ["--policy","owner.policy"]);
  const x = failed(policy);
  assert.equal(policy.claims[0].file, "owner.policy");
  assert.equal(policy.trace[0].state, "Impossible");
  assert.equal(policy.claims[0].sourceCheck.status, "endpoint-excluded");
  assert.deepEqual(policy.claims[0].sourceCheck.candidateStates, ["Impossible","Done"]);
  assert.deepEqual(policy.claims[0].sourceCheck.excludedStates, ["Impossible"]);
  assert.equal(x.status, "other-execution");
  assert.match(x.summary, /cannot reach Impossible.*SQLite violated.*Done.*another path/);
  checkViolation(policy, x.digest);
  assert.deepEqual(x.observed.trace.map(s=>s.event), ["init","Finish"]);
  assert.deepEqual(x.proof.atoms.map(a=>a.observed), ["done"]);
  const { bindings:{ choiceMachine:m, choiceViews:v } } = await build();
  for (const n of [-1,4,5,7,8,Number.MAX_SAFE_INTEGER]) {
    db.createInstance(m, String(n), { n });
    assert.equal(db.getState(String(n)).state.tag, "Waiting");
    db.dispatchEvent(m, String(n), { kind:"Finish" });
    const { state } = db.getState(String(n));
    assert.equal(state.tag, "Done");
    assert.equal(v.v1(state), "done");
  }
});

test("a blocked write cannot witness a failing initial invariant", async t => {
  const { run, build, db } = setup(t, intro + `
contract {
  enforce reject on Bank.pay(key, value) => key != id
  invariant empty: always (!pending(Bank.pay))
}`);
  const r = run("verify");
  assert.equal(r.trace.length, 1);
  const x = failed(r);
  assert.equal(x.status, "unreplayed");
  assert.ok(x.gaps.includes("ContractError"));
  assert.equal(x.observed, undefined);
  const { bindings:{ payoutMachine:m } } = await build();
  assert.throws(() => db.createInstance(m, "o", { id:"paid", cents:1 }), ContractError);
  assert.equal(db.db.prepare("SELECT count(*) n FROM outbox").get().n, 0);
});

test("a repeated input can select a real violation inside the right state tag", async t => {
  const { run, build, db } = setup(t, `module Label
version 1
fn rare(x: String) -> Bool { x + x == "opaque-pairopaque-pair" }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine Label(x: String) { init() => enter Done(if rare(x) { Reject } else { Accept }) }
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { invariant accepted: always (view(v1) == "yes") }`);
  const c = run("verify");
  const x = failed(c);
  assert.equal(c.claims[0].sourceCheck.status, "not-excluded");
  assert.equal(x.status, "replayed");
  assert.equal(x.proof.holds, false);
  assert.deepEqual(x.inputs, [{ atMs:0,init:{ x:"opaque-pair" } }]);
  assert.equal(x.explored.matched, 1);
  const { bindings:{ labelMachine:m, labelViews:v } } = await build();
  db.createInstance(m, "o", { x:"opaque-pair" });
  assert.equal(v.v1(db.getState("o").state), "no");
});

test("recover a lost write and compare the actual pending request against the policy", t => {
  const retry = intro.replace("send Bank.lookup(id, timeout: 5s)\n      enter Checking",
    "send Bank.pay(id, cents, timeout: 5s)\n      enter Paying");
  assert.notEqual(retry, intro);
  const { save, run } = setup(t, retry);
  save("owner.policy", `contract {
  invariant no_retry: always (seen(Bank.pay::UncertainCrash) ==> !pending(Bank.pay))
}`);
  const x = failed(run("verify", ["--policy","owner.policy"]));
  assert.equal(x.status, "replayed", JSON.stringify(x));
  assert.equal(x.reboots.length, 1);
  assert.equal(x.inputs.at(-1).event.kind, "Bank.pay::UncertainCrash");
  assert.deepEqual(x.observed.pending, ["Bank.pay"]);
  // The recovery pump claims the new request before returning. It is
  // still pending in the contract until a reply settles it.
  assert.deepEqual(x.rows.map(r=>[r.kind,r.status]), [["Bank.pay","Settled"],["Bank.pay","Dispatched"]]);
  assert.deepEqual(x.calls.map(c=>[c.attemptId,c.boot]), [[1,1],[2,2]]);
  assert.deepEqual(x.proof.atoms.map(a=>a.observed), [true,true]);
  save("test.gamma", intro);
  const repaired = run("verify", ["--policy","owner.policy"], process.env, 0);
  assert.equal(repaired.status, "bounded");
  assert.equal(repaired.claims[0].execution, undefined);
});

test("a missing worker leaves the invariant blocking and liveness is never confirmed by a finite run", t => {
  const { dir, save, run } = setup(t, choice + "\ncontract { invariant always_waiting: always (in Waiting) }");
  save("node", "#!/bin/sh\nexit 127\n", 0o755);
  const unavailable = failed(run("verify", [], { ...process.env, PATH:dir+":"+process.env.PATH }));
  assert.equal(unavailable.status, "unavailable");
  save("test.gamma", choice + "\ncontract { liveness must_finish: always (in Waiting ~> is_terminal) }");
  const live = run("verify");
  assert.equal(failed(live), undefined);
  assert.equal(live.claims[0].name, "Live_must_finish");
});

test("exclusions cover every violating result of the same public answer, including under negation", async t => {
  const desk = `module Desk
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
type Decision = Accept | Reject | Retry
states v1 { terminal Done(Decision) }
machine Desk(x: Int) {
  init() => enter Done(if never(x) { Reject } else { if x == 17 { Retry } else { Accept } })
}
type Reply { label: String, final: Bool }
view v1 -> Reply {
  Done(d) => match d {
    Reject => Reply { label:"no", final:true }
    Retry => Reply { label:"no", final:false }
    Accept => Reply { label:"yes", final:true }
  }
}
`;
  const { dir, save, run, build, db } = setup(t, desk +
    'contract { invariant strict: always (view(v1.label) == "yes" || !(view(v1.final) == true)) }');
  const c = run("verify", ["--out","proof"]);
  const miss = failed(c);
  assert.equal(miss.status, "unreplayed");
  const source = c.claims[0].sourceCheck;
  assert.equal(source.status, "all-excluded");
  assert.deepEqual(source.candidateStates, ["Done"]);
  assert.deepEqual(source.excludedStates, []);
  assert.deepEqual(source.candidateResults, ["Done.Reject"]);
  assert.deepEqual(source.excludedResults, ["Done.Reject"]);
  assert.match(miss.summary, /cannot reach Done\.Reject/);
  assert.deepEqual(source.traceExclusions, ["Done.Reject"]);
  const read = name => readFileSync(join(dir,"proof",name),"utf8");
  const table = JSON.parse(read("witness-states.json"));
  assert.equal(table.digest, miss.digest);
  const input = read(table.proof.file);
  assert.equal(createHash("sha256").update(input).digest("hex"), source.certificate);
  const z3 = spawnSync("z3",["-in","-smt2"],{ encoding:"utf8",input });
  assert.equal(z3.status, 0, z3.stderr);
  assert.deepEqual(z3.stdout.trim().split(/\r?\n/), ["sat","unsat"]);
  checkViolation(c, miss.digest);
  for (const change of [
    s => { s.excludedResults = []; },
    s => { s.traceExclusions = []; },
    s => { s.candidateResults.push("Done.Retry"); },
    s => { s.digest = "0".repeat(64); },
  ]) {
    const edited = structuredClone(c);
    change(edited.claims[0].sourceCheck);
    assert.throws(() => checkViolation(edited, miss.digest));
  }
  save("test.gamma", desk + 'contract { invariant either: always (view(v1.label) == "yes") }');
  const either = run("verify");
  const x = failed(either);
  const open = either.claims[0].sourceCheck;
  assert.deepEqual(open.candidateResults, ["Done.Reject","Done.Retry"]);
  assert.deepEqual(open.excludedResults, ["Done.Reject"]);
  const first = either.trace[0].viewVariant === "Reject";
  assert.equal(open.status, first ? "endpoint-excluded" : "not-excluded");
  assert.equal(x.status, first ? "other-execution" : "replayed");
  assert.equal(x.observed.result, "Done.Retry");
  assert.deepEqual(x.inputs[0].init, { x:17 });
  checkViolation(either, x.digest);
  const { bindings:{ deskMachine:m, deskViews:v } } = await build();
  db.createInstance(m, "order", { x:17 });
  const { state } = db.getState("order");
  assert.equal(state.value.tag, "Retry");
  assert.deepEqual(v.v1(state), { label:"no", final:false });
});

test("a missing solver preserves a concrete counterexample and cannot justify a search miss", t => {
  const { dir, save, run } = setup(t, choice + "\ncontract { invariant never_done: always (!in Done) }");
  save("z3", "#!/bin/sh\nexit 127\n", 0o755);
  const verify = () => run("verify", [], { ...process.env, PATH:dir+":"+process.env.PATH });
  const real = verify();
  assert.equal(failed(real).status, "replayed");
  assert.equal(real.claims[0].sourceCheck.status, "unavailable");
  save("test.gamma", choice + "\ncontract { invariant private_state: always (!in Impossible) }");
  const miss = verify();
  assert.equal(failed(miss).status, "unreplayed");
  assert.equal(miss.claims[0].sourceCheck.status, "unavailable");
  assert.match(failed(miss).summary, /remains open/);
});

test("an excluded intermediate state does not exclude a reachable endpoint", t => {
  const { run } = setup(t, `module Bypass
version 1
fn never(n: Int) -> Bool { n < 5 && n > 7 }
event { Go }
states v1 { Shortcut Start More terminal Done }
machine Bypass(n: Int) {
  init() => { if never(n) { enter Shortcut } else { enter Start } }
  state Shortcut { on Go => enter Done }
  state Start { on Go => enter More }
  state More { on Go => enter Done }
}
contract { invariant incomplete: always (!is_terminal) }`);
  const c = run("verify");
  const x = failed(c);
  assert.equal(x.status, "other-execution");
  assert.deepEqual(c.trace.map(s=>s.state), ["Shortcut","Done"]);
  assert.deepEqual(x.observed.trace.map(s=>s.state), ["Start","More","Done"]);
  assert.equal(c.claims[0].sourceCheck.status, "path-excluded");
  assert.deepEqual(c.claims[0].sourceCheck.traceExclusions, ["Shortcut"]);
  assert.match(x.summary,/cannot reach Shortcut.*SQLite violated.*Done.*another path/);
  checkViolation(c, x.digest);
  c.claims[0].sourceCheck.proofExclusions.push("More");
  assert.throws(() => checkViolation(c, x.digest), /contradicts/);
});

test("a conflicting source exclusion preserves the evidence and adds a diagnostic", t => {
  const { dir, save, run } = setup(t, choice + '\ncontract { invariant waiting: always (view(v1) == "pending") }');
  // Leave all source, proof inputs and SQLite history untouched. Corrupt
  // one proof-table entry for the separate path's intermediate state.
  save("node", "#!"+process.execPath+`
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const proof = args[0].endsWith("/witness-exclusions.mjs");
const r = spawnSync(process.execPath,args,{ stdio:["inherit",proof?"pipe":"inherit","inherit"],encoding:"utf8" });
if (proof) process.stdout.write(process.env.CHANGE_BUILD ?
  r.stdout.replace(/^[a-f0-9]{64}/,"0".repeat(64)) : r.stdout.replace("Waiting open","Waiting excluded"));
process.exit(r.status ?? 1);
`, 0o755);
  const env = { ...process.env, PATH:dir+":"+process.env.PATH };
  const c = run("verify", [], env);
  assert.equal(c.status, "counterexample");
  assert.deepEqual(c.diagnostics.map(d=>d.code), ["E0807","E0829"]);
  const x = c.claims[0].execution;
  assert.equal(x.status, "disagreement");
  assert.equal(x.conflict, "Waiting");
  assert.equal(x.observed.state, "Done");
  assert.equal(x.proof.holds, false);
  assert.throws(() => checkViolation(c, x.digest), /contradicts/);
  const wrong = run("verify", [], { ...env, CHANGE_BUILD:"1" });
  assert.equal(wrong.status, "counterexample");
  assert.deepEqual(wrong.diagnostics.map(d=>d.code), ["E0807","E0829"]);
  assert.equal(wrong.claims[0].sourceCheck, undefined);
  assert.equal(wrong.claims[0].execution.status, "unavailable");
});
