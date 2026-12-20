// Use the public verifier on the real programs and two private edits.
// The policy and the calling task stay unchanged in both comparisons.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const root = join(import.meta.dirname,"../..");
const gamma = join(root,"compiler/bin/gamma");
const payout = join(root,"04-bench/exp2-payout/payout.gamma");
const writer = join(root,"04-bench/exp4-payments/writer.gamma");

function edit(dir,file,dependency,from,to) {
  const body = readFileSync(file,"utf8");
  assert.equal(body.split(from).length,2,"Expected exactly one edit in "+basename(file));
  const copy = join(dir,basename(file));
  copyFileSync(join(dirname(file),dependency),join(dir,dependency));
  writeFileSync(copy,body.replace(from,to));
  return copy;
}

function check(file,args,expected) {
  const child = spawnSync(gamma,["verify",file,"--core","--json",...args],
    {encoding:"utf8",maxBuffer:4<<20});
  if (child.error) throw child.error;
  if (!child.stdout) throw Error(child.stderr || "No report from Gamma");
  const report = JSON.parse(child.stdout);
  const why = report.error ?? report.failures.map(f=>f.reason).join(". ");
  if (!report.completed) throw Error("Could not verify "+basename(file)+". "+why);
  assert.equal(child.status,expected === "met" ? 0 : 1,why);
  assert.equal(report.status,expected,why);
  const [u] = report.subjects;
  return {rows:Object.fromEntries(u.questions.map(q=>[q.id,q])),runs:u.traces};
}

function payments(dir) {
  const args = ["--policy",join(dirname(payout),"payout.policy"),
    "--require","Inv_payment_limit","--require","Reach_fifth_payment_request"];
  console.log("Payout · Can it queue a sixth payment request?");
  const original = check(payout,args,"met");
  const fifth = original.rows["policy/fifth_payment_request"].executions[0];
  assert.equal(original.rows["policy/payment_limit"].status,"proved");
  assert.equal(fifth.atoms.find(a=>a.term[0] === "sent" && a.term[1] === "Bank.bank_payout").observed,5);
  assert.ok(original.runs[fifth.trace].reopened);
  console.log("  Original       Proved at most 5. SQLite reached 5.");
  const changed = edit(dir,payout,"approval.gamma","p.attempts + 1","1");
  const {rows,runs} = check(changed,args,"unverified");
  const limit = rows["policy/payment_limit"];
  assert.equal(limit.status,"refuted");
  const [bad] = limit.executions;
  assert.ok(runs[bad.trace].reopened);
  assert.equal(bad.atoms.find(a=>a.term[0] === "sent" && a.term[1] === "Bank.bank_payout").observed,6);
  console.log("  Reset to 1     SQLite queued request 6 on "+bad.event+" at decision "+bad.decision+".");
}

function receipts(dir) {
  const rule = "caller/Ledger.record/own_receipt";
  const args = ["--peer",join(dirname(writer),"payout-v2.gamma"),
    "--require","batch/subject","--require",rule];
  console.log("\nWriter · Does the receipt match the waiting caller’s posting?");
  const original = check(writer,args,"met");
  assert.equal(original.rows[rule].status,"proved");
  assert.ok(original.runs.some(t=>t.reopened && t.published === 2 && !t.waiting));
  console.log("  Original       Proved the caller’s rule. SQLite published both answers.");
  const changed = edit(dir,writer,"protocol.gamma"," && item.posting == receipt.posting","");
  const {rows,runs} = check(changed,args,"unverified");
  assert.equal(rows["batch/subject"].status,"proved");
  assert.equal(rows[rule].status,"refuted");
  const [bad] = rows[rule].executions;
  const run = runs[bad.trace];
  assert.ok(run.reopened && bad.stage === "veto" && run.refused === "own_receipt" && run.waiting > 0);
  console.log("  Omit posting   Right ticket, wrong receipt. The caller blocked publication.");
}

const dir = mkdtempSync(join(tmpdir(),"gamma-core-"));
try {
  payments(dir);
  receipts(dir);
  console.log("\nChecks cover queued requests and proposed replies. Bank debits and receipt truth need independent evidence.");
} catch (e) {
  console.error("The verification demo stopped.",e.message.includes("z3 ENOENT") ?
    "Install Z3 and make sure z3 is on your PATH." : e.message);
  process.exitCode = 1;
} finally { rmSync(dir,{recursive:true,force:true}); }
