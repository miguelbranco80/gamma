// Compare the source induction with independent schedules in the real outbox.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { shortDispatchWindows } from "../../compiler/bin/model/issue-text.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout = "04-bench/exp2-payout/";
const proofAnswers = input => execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:5000}).trim().split(/\r?\n/);

async function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-window-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  if (source.includes("approval.gamma")) writeFileSync(join(dir,"approval.gamma"),stripped(payout+"approval.gamma"));
  const { bindings,digest } = await compile(gamma,file);
  const report = await issueCutoffs(gamma,file,digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(report.windows.digest,digest);
  for (const row of report.windows.rows) {
    if (!row.proof) continue;
    const body = readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(body),row.proof.digest);
    assert.deepEqual(proofAnswers(body),row.proof.expected);
    if (row.status!=="proved") continue;
    assert.deepEqual(row.proof.expected,["sat","unsat"]);
    const from = "offsetMs () Int "+row.offsetMs;
    assert.deepEqual(proofAnswers(body.replace(from,from+"0")),["sat","sat"]);
  }
  return { dir,bindings,report,row:report.windows.rows[0],lines:shortDispatchWindows(report) };
}

async function boundary(machine,dbPath,offset,shift) {
  let now = 11;
  const open = bootId => new SqliteGammaStore({dbPath,bootId,nowMs:()=>now});
  let store = open("one");
  const calls = [];
  const cutoff = 700 + offset;
  const runner = () => createRunner(machine,store,{
    execEmit() {},
    async execSend(cmd) {
      if (cmd.kind==="Bank.bank_lookup") return {tag:"NotFound"};
      assert.equal(cmd.kind,"Bank.bank_payout");
      assert.equal(cmd.safeUntilMs,cutoff);
      calls.push(now);
      return calls.length===1 ? {tag:"TimedOut"} : {tag:"Paid",value:"receipt"};
    },
  });
  try {
    let r = runner();
    r.create("p",{req:"invoice",amount:17});
    // The approval arrives early. Only its later replay queues payment.
    now = 20;
    assert.ok(r.dispatch("p",{kind:"Approve",payload:{who:"jo",sig:"sig:invoice:jo",epoch:1}}).deferred);
    const checks = store.claimPendingOutbox("p",now,machine.protocol.command);
    assert.equal(checks.length,2);
    for (const [i,{kind,attemptId,claimGen}] of checks.entries()) {
      now = i ? 700 : 100;
      assert.ok(r.dispatch("p",{kind:kind+"::Pass",attemptId,claimGen}).accepted);
    }
    const dates = () => store.db.prepare("SELECT safe_until_ms FROM outbox WHERE kind='Bank.bank_payout'")
      .all().map(row=>row.safe_until_ms);
    assert.deepEqual(dates(),[cutoff]);
    now = 900;
    await r.pumpUntilQuiescent("p",8);
    now += 5000;
    const [timer] = store.findDueTimers("p",now);
    assert.ok(r.dispatch("p",{kind:timer.name,timerId:timer.timerId,payload:{at:timer.dueAtMs}}).accepted);
    assert.deepEqual(dates(),[cutoff,cutoff]);
    store.close();
    now = cutoff + shift;
    store = open("two");
    r = runner();
    await r.pumpUntilQuiescent("p",8);
    assert.deepEqual(calls,shift<0 ? [900,cutoff-1] : [900]);
    assert.equal(r.getState("p").state.tag,shift<0 ? "Paid" : "NeedsReconciliation");
  } finally { store.close(); }
}

test("the first decision queuing payment sets the cutoff, even for a deferred approval", async t=>{
  for (const days of [6,8]) {
    const code = stripped(payout+"payout.gamma").replace("now + 6d","now + "+days+"d");
    const { row,lines,bindings,dir,report } = await fixture(t,code);
    assert.equal(row.status,"proved",row.reason);
    const expected = days * 86_400_000;
    assert.equal(row.offsetMs,expected);
    assert.deepEqual(row.firstSites.map(s=>s.event),["Approve"]);
    assert.deepEqual(row.laterSites.map(s=>s.event),["RetryNow"]);
    assert.match(lines[0],new RegExp("Bank.bank_payout.*"+days+"d.*Approve"));
    for (const shift of [-1,0]) await boundary(bindings.payoutFlowMachine,join(dir,"worker"+shift),expected,shift);
    for (const change of [
      w=>w.digest="stale",w=>w.rows[0].example.safeUntilMs++,w=>w.rows[0].proof.expected[1]="sat"
    ]) {
      const copy=structuredClone(report);
      change(copy.windows);
      assert.deepEqual(shortDispatchWindows(copy),[]);
    }
  }
});

const probe = `module Beacon
version 1
external Relay { send readonly poll(timeout: Duration, safe_until: Instant) -> Yes | TimedOut | Expired }
states v1 { Running { stop: Instant } Paused { limit: Instant } terminal Done }
machine Beacon(code: Int, span: Duration) uses Relay {
  init() => {
    let stop = now + 17s
    send Relay.poll(timeout: 15ms, safe_until: stop)
    enter Running { stop: stop }
  }
  state Running(s) {
    on Relay.poll::TimedOut => enter Paused { limit: s.stop }
    on Relay.poll::{Yes | Expired} => enter Done
  }
  state Paused(w) after 2ms => Go {
    on Go => {
      send Relay.poll(timeout: 15ms, safe_until: w.limit)
      enter Running { stop: w.limit }
    }
  }
}`;

// Exercise the third issue too. A correct second send can quietly store a
// different value for the next retry. No search or sampled trace is used.
function poll(machine,code=0,span=17000) {
  let now = 100;
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    store.createInstance(machine,"b",{code,span});
    const dates = [];
    for (let i=0;i<3;i++) {
      const [cmd] = store.claimPendingOutbox("b",now,machine.protocol.command);
      dates.push(cmd.safeUntilMs);
      if (i===2) break;
      now += 15;
      assert.ok(store.dispatchEvent(machine,"b",{
        kind:"Relay.poll::TimedOut",attemptId:cmd.attemptId,claimGen:cmd.claimGen,
      }).accepted);
      now += 2;
      const [timer] = store.findDueTimers("b",now);
      assert.ok(store.dispatchEvent(machine,"b",{kind:"Go",timerId:timer.timerId,payload:{at:now}}).accepted);
    }
    return dates;
  } finally { store.close(); }
}

test("a renamed saved instant survives a cycle, but fresh and later issues are checked separately", async t=>{
  const ok = await fixture(t,probe);
  assert.equal(ok.row.status,"proved",ok.row.reason);
  assert.equal(ok.row.offsetMs,17000);
  assert.match(ok.lines[0],/Relay.poll.*17s.*init/);
  assert.deepEqual(shortDispatchWindows({...ok.report,status:"disagreement"}),[]);
  assert.deepEqual(poll(ok.bindings.beaconMachine),[17100,17100,17100]);
  const refactor = await fixture(t,probe.replace("stop: stop","stop: now + 17s")
    .replace("limit: s.stop","limit: s.stop + 0ms"));
  assert.equal(refactor.row.status,"proved",refactor.row.reason);
  assert.deepEqual(poll(refactor.bindings.beaconMachine),[17100,17100,17100]);
  for (const [source,dates] of [
    [probe.replace("limit: s.stop","limit: s.stop + 1ms"),[17100,17101,17102]],
    [probe.replace("safe_until: w.limit","safe_until: now + 17s"),[17100,17117,17134]],
    [probe.replace("stop: w.limit","stop: now + 17s"),[17100,17100,17117]],
    [probe.replace("enter Paused { limit: s.stop }",
      "if code == 987654321 { enter Paused { limit: now + 17s } } else { enter Paused { limit: s.stop } }"),
      [17100,17115,17132]],
  ]) {
    const bad = await fixture(t,source);
    assert.equal(bad.row.status,"open");
    assert.deepEqual(bad.lines,[]);
    assert.deepEqual(poll(bad.bindings.beaconMachine,987654321),dates);
  }
});

test("an input can supply a fixed offset only if the sending paths establish it", async t=>{
  const dynamic = probe.replace("now + 17s","now + span");
  const any = await fixture(t,dynamic);
  assert.equal(any.row.status,"open");
  assert.deepEqual(poll(any.bindings.beaconMachine,0,9000),[9100,9100,9100]);
  const gated = dynamic.replace("init() => {","init() => if span == 17s {")
    .replace("  state Running","  else { enter Done }\n  state Running");
  const ok = await fixture(t,gated);
  assert.equal(ok.row.status,"proved",ok.row.reason);
  assert.equal(ok.row.offsetMs,17000);
  assert.deepEqual(poll(ok.bindings.beaconMachine),[17100,17100,17100]);
});

test("a uniform cutoff does not imply that all requests can still be dispatched", async t=>{
  const {row,bindings:{beaconMachine:m}} = await fixture(t,probe.replace("17s","7ms"));
  assert.equal(row.offsetMs,7);
  let now = 100;
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    const calls = [];
    const r = createRunner(m,s,{execEmit:assert.fail,async execSend(cmd) {
      calls.push(cmd.safeUntilMs);
      now += 15;
      return {tag:"TimedOut"};
    }});
    r.create("b",{code:0,span:7});
    await r.pumpUntilQuiescent("b",4);
    now += 2;
    await r.pumpUntilQuiescent("b",4);
    assert.deepEqual(calls,[107]);
    assert.deepEqual(s.db.prepare("SELECT safe_until_ms FROM outbox").all().map(r=>r.safe_until_ms),[107,107]);
    assert.equal(r.getState("b").state.tag,"Done");
  } finally { s.close(); }
});

test("a deadline from startup cannot be attributed to the first request on a later event", async t=>{
  const source = probe.replace("states v1 {","event { Begin }\nstates v1 { Idle { until: Instant }")
    .replace("init() => {\n    let stop = now + 17s",
      "init() => enter Idle { until: now + 17s }\n  state Idle(i) { on Begin => {\n    let stop = i.until")
    .replace("state Running(s) {","}\n  state Running(s) {\n    ignore Begin")
    .replace("on Go =>","ignore Begin\n    on Go =>");
  const {row,bindings:{beaconMachine:m},lines} = await fixture(t,source);
  assert.equal(row.status,"open");
  assert.deepEqual(lines,[]);
  let now = 100;
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    s.createInstance(m,"b",{code:0,span:17000});
    now = 5800;
    assert.ok(s.dispatchEvent(m,"b",{kind:"Begin"}).accepted);
    const [cmd] = s.claimPendingOutbox("b",now,m.protocol.command);
    assert.equal(cmd.safeUntilMs,17100);
    assert.equal(cmd.safeUntilMs-now,11300);
  } finally { s.close(); }
});

const lanes = `module Route
version 1
external Api { send create(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | UncertainCrash | Expired lanes(a,b) }
states v1 { Waiting { stop: Instant } Again terminal Done }
machine Route uses Api {
  init() => {
    let end = now + 1500ms
    send Api.create.a(timeout: 20ms,safe_until: end)
    enter Waiting { stop: end }
  }
  state Waiting(s) {
    on Api.create.a::TimedOut => {
      send Api.create.b(timeout: 20ms,safe_until: s.stop)
      enter Again
    }
    on Api.create.a::{Ok | UncertainCrash | Expired} => enter Done
  }
  state Again { on Api.create.b::{Ok | TimedOut | UncertainCrash | Expired} => enter Done }
}`;

test("a change of lane cannot hide a second cutoff for the same method", async t=>{
  const ok = await fixture(t,lanes);
  assert.equal(ok.report.windows.rows.length,1);
  assert.equal(ok.row.operation,"Api.create");
  assert.equal(ok.row.offsetMs,1500,ok.row.reason);
  assert.deepEqual(ok.row.laterSites.map(s=>s.route),["Api.create.b"]);
  const bad = await fixture(t,lanes.replace("safe_until: s.stop","safe_until: now + 1500ms"));
  assert.equal(bad.row.status,"open");
  assert.deepEqual(bad.lines,[]);
  const both = await fixture(t,lanes.replace("    enter Waiting",
    "    send Api.create.b(timeout: 20ms,safe_until: now + 1501ms)\n    enter Waiting")
    .replace("state Waiting(s) {","state Waiting(s) {\n    on Api.create.b::{Ok | TimedOut | UncertainCrash | Expired} => enter Done"));
  assert.equal(both.row.status,"open");
  assert.deepEqual(both.row.firstSites.map(s=>s.route),["Api.create.a","Api.create.b"]);
});
