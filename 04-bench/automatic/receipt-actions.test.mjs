// Reopening can finish the write without a lookup. This leaves no pair
// of receipts to compare, even when the timeout path has a proof.
import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { receiptActionLines } from "../../compiler/bin/model/receipt-actions.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { writeOutcomes } from "../../compiler/bin/model/write-outcomes.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const survey = join(import.meta.dirname,"receipt-equations.mjs");
const lookup = "{ send Vault.find(key, timeout: 2s) enter Checking }";
const code = (timeout=lookup,crash="enter Failed")=>`module Book
version 1
external Vault {
  send put(key: String, timeout: Duration) -> Stored(String) | Refused | TimedOut | UncertainCrash
  send readonly find(key: String, timeout: Duration) -> Found(String) | TimedOut
}
states v1 { Writing Checking terminal Done(String) terminal Failed }
machine Book(key: String) uses Vault {
  init() => { send Vault.put(key, timeout: 2s) enter Writing }
  state Writing {
    on Vault.put::Stored(v) => enter Done(v)
    on Vault.put::Refused => enter Failed
    on Vault.put::TimedOut => ${timeout}
    on Vault.put::UncertainCrash => ${crash}
  }
  state Checking {
    on Vault.find::Found(v) => enter Done(v)
    on Vault.find::TimedOut => enter Failed
  }
}`;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-receipt-actions-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

async function inspect(dir,src,source) {
  const file = join(dir,src);
  writeFileSync(file,source);
  const p = await enforcedProgram(bin,file);
  const digest = p.info.digest;
  const seeds = {groups:new Map([[0,[[{init:{key:"blue"},atMs:0}]]]]),gaps:new Set()};
  return {
    currentExecutions:{program:p.info},
    writeOutcomes:await writeOutcomes(bin,file,digest,seeds),
    receiptPaths:await receiptPaths(bin,file,digest,seeds),
    reopenedReceipts:await receiptPaths(bin,file,digest,seeds,undefined,undefined,"UncertainCrash")
  };
}

test("two recorded writes must match through the handoff, including the owner transition",async t=>{
  const dir = scratch(t);
  const e = await inspect(dir,"app.gamma",code());
  assert.equal(e.receiptPaths.agreement.rows[0].status,"proved");
  assert.equal(e.reopenedReceipts.status,"unreached");
  assert.equal(e.reopenedReceipts.agreement,undefined);
  const [a] = e.writeOutcomes.answers;
  assert.deepEqual(a.recorded.records,[{method:"Vault.put",payload:{key:"blue"}}]);
  assert.deepEqual(a.recorded.reboots,[{kind:"Vault.put",attemptId:1,atMs:0,boot:1}]);
  assert.equal(a.recorded.read,undefined);
  assert.match(receiptActionLines(e)[0],/timeout requested Vault.find and reopening .* ended in Failed/);
  for (const change of [
    (a,r)=>r.program.digest="stale", a=>a.start.inputs[0].init.key="other",
    a=>a.write.attemptId++, a=>a.recorded.records[0].payload.key="other",
    a=>a.recorded.reboots=[], a=>a.recorded.steps[0].state="Done",
    (a,r)=>r.samples[0].recovered.history.read.boot++
  ]) {
    const bad = structuredClone(e);
    change(bad.writeOutcomes.answers[0],bad.receiptPaths);
    assert.deepEqual(receiptActionLines(bad),[]);
  }
  const reverse = await inspect(dir,"reverse.gamma",code("enter Failed",lookup));
  assert.match(receiptActionLines(reverse)[0],/timeout ended in Failed and reopening .* requested Vault.find/);
  const alike = await inspect(dir,"both.gamma",code(lookup,lookup));
  assert.equal(alike.reopenedReceipts.agreement.rows[0].status,"proved");
  assert.deepEqual(receiptActionLines(alike),[]);
});

test("a missed prefix cannot exclude an alternative lookup in the same loss handler",async t=>{
  const dir = scratch(t);
  for (const [i,body] of ["enter Failed",'if key == "other" '+lookup+' else { enter Failed }'].entries()) {
    const src = "case"+i+".gamma";
    const evidence = await inspect(dir,src,code(lookup,body));
    assert.equal(evidence.reopenedReceipts.status,"unreached");
    const path = join(dir,"review-"+i);
    mkdirSync(path);
    writeFileSync(join(path,"report.json"),JSON.stringify({files:[src],evidence}));
  }
  const result = invoke(dir,process.execPath,[survey,"--reopen","--explain","."]);
  assert.equal(result.status,0,result.stderr);
  const counts = JSON.parse(result.stdout.slice(2));
  assert.equal(counts.comparisons,0);
  assert.equal(counts.unreached,2);
  const [a,b] = counts.missing;
  assert.equal(a.classification,"terminal-without-read");
  assert.equal(a.loss,"Vault.put::UncertainCrash");
  assert.deepEqual(a.targets,["Failed"]);
  assert.equal(b.classification,"unreached");
});

test("an observed terminal decision after restart is visible in both CLI reports", t=>{
  const dir = scratch(t);
  writeFileSync(join(dir,"app.gamma"),code());
  for (const args of [["--brief"],[]]) {
    const r = invoke(dir,bin,["review","app.gamma",...args]);
    assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/Same recorded Vault\.put in \w+ · timeout requested Vault\.find and reopening \(UncertainCrash\) ended in Failed\./);
  }
});
