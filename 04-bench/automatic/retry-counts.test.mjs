// Run the generated machine against a separate adapter. The only inputs
// to review are the executable and what it imports.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { afterRead } from "../../compiler/bin/model/after-read.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { retryCounts } from "../../compiler/bin/model/retry-counts.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke,stripped } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");

function write(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-retry-count-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  return {file,dir};
}

function review(t,source,approval=false) {
  const {file,dir} = write(t,source);
  if (approval) writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const r = invoke(dir,bin,["review",file,"--brief","--out","audit"]);
  assert.equal(r.status,0,r.stderr+r.stdout);
  const {status,evidence:e} = JSON.parse(readFileSync(join(dir,"audit/report.json")));
  assert.equal(status,"analyzed");
  assert.equal(e.afterRead.status,"sampled",e.afterRead.error);
  return {file,dir,e,text:r.stdout};
}

const solve = input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000}).trim().split(/\s+/);
function certificate(dir,proof,answers) {
  const script = readFileSync(join(dir,"audit/current",proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(solve(script),answers);
  return script;
}

// Different request and clock from the replay. Allow real timers to
// fire, charge the full timeout and inspect the actual committed rows.
async function oracle(file,sample,reset) {
  const {bindings:{payoutFlowMachine}} = await compile(bin,file);
  const start = 1_000_000, writes = [], values = [];
  let now = start;
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>now});
  try {
    const runner = createRunner(payoutFlowMachine,store,{
      execEmit() {},
      async execSend(cmd) {
        if (cmd.kind.startsWith("Checks.run_")) return {tag:"Pass"};
        if (cmd.kind==="Bank.bank_lookup") return {tag:"NotFound"};
        assert.equal(cmd.kind,"Bank.bank_payout");
        writes.push({...cmd,atMs:now-start});
        now+=cmd.timeoutMs;
        return {tag:"TimedOut"};
      }
    });
    const state = ()=>runner.getState("p").state;
    runner.create("p",{req:"p",amount:100});
    await runner.pump("p");
    runner.dispatch("p",{kind:"Approve",payload:{who:"bob",sig:"sig:p:bob",epoch:1}});
    for (let i=0;i<5;i++) {
      await runner.pump("p");
      assert.equal(state().tag,"Reconciling");
      values.push(state().value.attempts);
      await runner.pump("p");
      assert.equal(state().tag,i===4 && !reset ? "NeedsReconciliation" : "RetryWait");
      now+=5000;
    }
    await runner.pump("p");
    assert.deepEqual(values,sample.values);
    const rows = store.db.prepare("SELECT * FROM outbox WHERE kind='Bank.bank_payout' ORDER BY attempt_id").all();
    assert.equal(rows.length,reset ? 6 : 5);
    assert.equal(writes.length,rows.length);
    for (const [i,w] of writes.entries()) {
      assert.deepEqual(w.payload,writes[0].payload);
      assert.equal(w.payload.key,"payout:p");
      assert.deepEqual(JSON.parse(rows[i].payload_json),w.payload);
      assert.equal(rows[i].attempt_id,w.attemptId);
      assert.equal(rows[i].safe_until_ms,w.safeUntilMs);
      const r = sample.writes[i];
      assert.deepEqual([w.attemptId,w.atMs,w.timeoutMs,w.safeUntilMs-start],
        [r.attemptId,r.atMs,r.timeoutMs,r.safeUntilMs]);
      assert.deepEqual(r.payload,sample.writes[0].payload);
    }
  } finally { store.close(); }
}

test("a local guard of five can coexist with six identical SQLite handoffs",async t=>{
  const base = stripped("04-bench/exp2-payout/payout.gamma");
  for (const reset of [false,true]) {
    const {file,dir,e,text} = review(t,reset ? base.replace("p.attempts + 1","1") : base,true);
    assert.match(text,/Bank.bank_payout.*6d.*Approve/);
    assert.doesNotMatch(text,/Swap [^\n]+\n  Examples use/);
    const {rows,induction,gaps} = e.afterRead.retryCounts;
    assert.deepEqual(gaps,[]);
    assert.equal(rows.length,1);
    const [{field,counts,maximum,upperBound,limit,proof,sample}] = rows;
    assert.equal(field,"saved.attempts");
    assert.equal(limit,5);
    assert.equal(maximum,reset ? 1 : 5);
    assert.equal(counts,!reset);
    assert.equal(upperBound,reset ? null : 5);
    assert.deepEqual(sample.values,reset ? [1,1,1,1,1] : [1,2,3,4,5]);
    assert.equal(sample.terminal,reset ? undefined : "NeedsReconciliation");
    assert.deepEqual(sample.writes.map(w=>w.atMs),[0,15000,30000,45000,60000,75000].slice(0,reset ? 6 : 5));
    assert.deepEqual(sample.reads.map(w=>w.atMs),[10000,25000,40000,55000,70000]);
    assert.match(text,reset ? /6 sends in 75s, same arguments.*NotFound → RetryWait \(L\d+\).*attempts < 5.*1 on all 5 checks/ :
      /At most 5 queued per fresh run.*5 NotFound replies led to NeedsReconciliation/);
    assert.equal(induction,e.currentInduction.proof.digest);
    certificate(dir,e.currentInduction.proof,["sat","unsat"]);
    const script = certificate(dir,proof,["sat","unsat","sat"]);
    // Lowering the cutoff fails even when induction proves attempts <= 1.
    const wrong = script.replace(/\(>= (x\d+) 5\)\)\)$/m,"(>= $1 4)))");
    assert.deepEqual(solve(wrong),["sat","sat","sat"]);
    await oracle(file,sample,reset);
  }
});

const parcel = `module Parcel
version 1
type Slip { sequence_no: Nat, horizon: Instant }
external Dock {
  send book(code: String, timeout: Duration, safe_until: Instant)
    -> Issued(String) | Expired | TimedOut | UncertainCrash
  send readonly scan(code: String, timeout: Duration)
    -> Existing(String) | Unknown | TimedOut
}
states v1 {
  Printing(Slip)
  Searching(Slip)
  Backoff(Slip)
  terminal Manual
  terminal Done(String)
}
machine Parcel(code: String) uses Dock {
  init() => {
    let end = now + 120s
    send Dock.book(code, timeout: 2s, safe_until: end)
    enter Printing(Slip { sequence_no: 1, horizon: end })
  }
  state Printing(s) {
    on Dock.book::Issued(label) => { enter Done(label) }
    on Dock.book::{TimedOut | UncertainCrash} => {
      send Dock.scan(code, timeout: 1s)
      enter Searching(s)
    }
    on Dock.book::Expired => { enter Manual }
  }
  state Searching(s) {
    on Dock.scan::Existing(label) => { enter Done(label) }
    on Dock.scan::{Unknown | TimedOut} => {
      if s.sequence_no + 1 >= 4 { enter Manual }
      else { enter Backoff(s) }
    }
  }
  state Backoff(s) after 3s => Next {
    on Next => {
      if now >= s.horizon { enter Manual }
      else {
        send Dock.book(code, timeout: 2s, safe_until: s.horizon)
        enter Printing(s with { sequence_no: 1 })
      }
    }
  }
}`;

test("an arithmetic guard with different names works, stale induction and a changed adapter do not",async t=>{
  const {file,e,text} = review(t,parcel);
  const {rows:[row]} = e.afterRead.retryCounts;
  assert.match(text,/Dock.book · 4 sends in 15s.*sequence_no < 3/);
  assert.deepEqual(row.sample.writes.map(c=>c.atMs),[0,5000,10000,15000]);
  const p = await enforcedProgram(bin,file), fresh = await program(bin,file,p), m = fresh.machine;
  const seeds = e.afterRead.rows;
  const stale = await retryCounts(bin,file,{...e.currentInduction,digest:"stale"},p,fresh,seeds);
  assert.deepEqual(stale.rows,[]);
  assert.match(stale.gaps.join(" "),/Different retry proof/);
  fresh.machine = {...m,step(state,event,...args) {
    const r = m.step(state,event,...args);
    if (event.kind!=="Next" || args[1]<10000) return r;
    return {...r,outboxCmds:r.outboxCmds.map(c=>({...c,payload:{code:"different"}}))};
  }};
  await assert.rejects(retryCounts(bin,file,e.currentInduction,p,fresh,seeds),RequestMismatch);
});

test("a permissive guard, an early cutoff, or a new request cannot support the same conclusion",async t=>{
  // Keep the first repeat identical. Only the third handoff differs.
  const changed = parcel.replace("type Slip { ","type Slip { changed: Bool, ")
    .replace("Slip { sequence_no: 1,", "Slip { changed: false, sequence_no: 1,")
    .replace("s with { sequence_no: 1 }","s with { sequence_no: 1, changed: true }");
  const send = "send Dock.book(code, timeout: 2s, safe_until: s.horizon)";
  const next = (before,after)=>changed.replace(send,
    "let x = if s.changed { "+after+" } else { "+before+" } "+send.replace(before,"x"));
  for (const source of [
    parcel.replace("s.sequence_no + 1 >= 4","s.sequence_no == 3"),
    parcel.replace("120s","11s"),
    next("code",'code + "!"'),
    next("2s","4s"),
    next("s.horizon","now + 6s"),
  ]) {
    const {file} = write(t,source);
    const facts = sourceFacts(bin,file);
    assert.equal(facts.status,"proved");
    const seeds = {groups:new Map([[0,[[{init:{code:"parcel-2"},atMs:0}]]]]),gaps:[]};
    const receipts = await receiptPaths(bin,file,facts.digest,seeds);
    const result = await afterRead(bin,file,{currentInduction:facts,
      currentExecutions:{program:receipts.program},receiptPaths:receipts});
    assert.equal(result.status,"sampled",result.error);
    assert(result.rows.some(s=>s.follow?.kind==="Dock.book"));
    assert.equal(result.retryCounts?.rows.length??0,0);
  }
});
