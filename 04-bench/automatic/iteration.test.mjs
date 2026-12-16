// Tiny independent state tables exercise a changing clock and fresh IDs.
// Each guide supplies only labels. The tags alone contain no data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { hash } from "../../compiler/bin/model/load.mjs";
import { checkIteration } from "../../compiler/bin/model/iteration.mjs";
import { replayLoop, reviewLoop, printRecurrence } from "../../compiler/bin/model/recurrence.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const answer = "Api.read::Busy";
const poll = `module Poll
version 1
external Api { send readonly read(id: Nat, timeout: Duration) -> Busy | Ready | TimedOut }
states v1 { Waiting(Nat) terminal Done }
machine Poll uses Api {
  init() => { send Api.read(0, timeout: 1s) enter Waiting(0) }
  state Waiting(n) {
    on Api.read::Busy => { send Api.read(n, timeout: 1s) stay Waiting(n) }
    on Api.read::{Ready | TimedOut} => enter Done
  }
}`;
const body = s => poll.replace("send Api.read(n, timeout: 1s) stay Waiting(n)",s);

function guide(start=0, period=2) {
  return { automatic:{ conditionalProgress:{
    adapterEvents:[answer], lossEvents:[], activeLoopWithBoth:{ cycleStart:start,
      trace:Array.from({length:1 + start + period},(_,i) => ({event:i ? answer : "Init",state:"Waiting"})) },
  } } };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-iteration-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"poll.gamma");
  async function machine() {
    const probe = await program(gamma,file);
    return program(gamma,file,probe);
  }
  async function run(text,hint=guide()) {
    writeFileSync(file,text);
    return replayLoop(gamma,file,hint);
  }
  return { dir,file,machine,run };
}

function closed(r) {
  assert.equal(r.status,"replayed",r.reason);
  assert.equal(r.iteration.status,"proved",r.iteration.reason);
  assert.equal(r.iteration.edges.length,r.period);
  return r.iteration.proof;
}

function pollTable(i,helper=false) {
  const table = [i%4,(i>>2)%4,(i>>4)%4];
  const values = [];
  let n = 0;
  while (n !== 3 && !values.includes(n)) { values.push(n); n = table[n]; }
  const start = values.indexOf(n);
  const next = `if n == 0 { ${table[0]} } else { if n == 1 { ${table[1]} } else { ${table[2]} } }`;
  let code = body(`let m = ${helper ? "next(n)" : next}
      if m == 3 { enter Done } else { send Api.read(m, timeout: 1s) stay Waiting(m) }`);
  if (helper) code = code.replace("external Api",`fn next(n: Nat) -> Nat { ${next} }\nexternal Api`);
  return { table,values,start,code };
}

test("all 64 three-value update tables agree with an independent trace",async t => {
  const {run,machine} = fixture(t);
  let proved = 0, finite = 0, calls = 0;
  for (let i=0; i<64; i++) {
    const {table,values,start,code} = pollTable(i);
    const r = await run(code,start < 0 ? guide() : guide(start,values.length-start));
    if (start < 0) {
      finite++;
      assert.equal(r.status,"unreplayed",code);
    } else {
      proved++;
      const proof = closed(r);
      assert.deepEqual(proof.word.map(x=>x.state.value),values.slice(start));
      assert.deepEqual(proof.word.map(x=>x.command.payload.id),values.slice(start));
    }
    let clock = 90, id = 0;
    const p = await machine();
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>clock});
    try {
      let expected = 0;
      const runner = createRunner(p.machine,db,{ async execSend(c) {
        calls++;
        assert.deepEqual([c.attemptId,c.payload.id],[++id,expected]);
        return { tag:"Busy" };
      } });
      runner.create("oracle",{});
      for (let j=1; j<=19; j++) {
        clock += 103*j;
        assert.equal((await runner.pump("oracle")).intentsDispatched,1);
        expected = table[expected];
        const state = runner.getState("oracle").state;
        if (expected === 3) { assert.equal(state.tag,"Done"); break; }
        assert.deepEqual(state,{tag:"Waiting",value:expected});
      }
      assert.equal(expected === 3,start < 0);
    } finally { db.close(); }
  }
  assert.deepEqual([proved,finite],[38,26]);
  assert.equal(calls,760);
});

test("an ID can reach a guard through aliases, even when the first five attempts agree",async t => {
  const {dir,run,machine} = fixture(t);
  writeFileSync(join(dir,"limit.gamma"),"module Limit\nversion 1\nfn early(x: Int) -> Bool { x < 6 }");
  const r = await run(body(`let a = send Api.read(n, timeout: 1s)
      let b = a
      if Limit.early(b) { stay Waiting(n) } else { stay Waiting(1) }`)
    .replace("external Api",'use "./limit.gamma"\nexternal Api'));
  assert.deepEqual(r.boundaries.map(b=>b.attemptId),[1,3,5]);
  assert.equal(r.iteration.status,"open");
  assert.match(r.iteration.reason,/attempt ID.*L/);
  const p = await machine();
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"six",nowMs:()=>0});
  try {
    const runner = createRunner(p.machine,store,{async execSend(){return {tag:"Busy"};}});
    runner.create("sample",{});
    for (let i=1; i<=5; i++) {
      await runner.pump("sample");
      assert.equal(runner.getState("sample").state.value,i < 5 ? 0 : 1);
    }
  } finally { store.close(); }
  // Even a dead branch with access to a fresh ID remains outside this rule.
  const hidden = await run(body(`if n == 99 {
      let a = send Api.read(n, timeout: 1s) stay Waiting(a)
    } else { send Api.read(n, timeout: 1s) stay Waiting(n) }`));
  assert.equal(hidden.iteration.status,"open");
  const cancel = await run(body(`cancel 9 send Api.read(n, timeout: 1s) stay Waiting(n)`));
  assert.match(cancel.iteration.reason,/cancellation/);
});

test("three equal snapshots cannot rule out the clock, a cutoff or an active timer",async t => {
  const {run,dir,machine} = fixture(t);
  writeFileSync(join(dir,"time.gamma"),"module Time\nversion 1\nfn clock(x: Instant) -> Nat { if x < 17 { 0 } else { 1 } }");
  const at = await run(body(`send Api.read(n, timeout: 1s)
    let x = Some(now)
    let k = match x { Some(t) => Time.clock(t) None => 0 }
    stay Waiting(k)`).replace("external Api",'use "./time.gamma"\nexternal Api'));
  assert.equal(at.status,"replayed",at.reason);
  assert.equal(at.iteration.status,"open");
  assert.match(at.iteration.reason,/clock/);
  const p = await machine();
  const once = t => p.machine.step({tag:"Waiting",value:0},{kind:answer,attemptId:1,claimGen:1},()=>2,t,{});
  assert.deepEqual([once(16).nextState.value,once(17).nextState.value],[0,1]);
  const timer = await run(poll.replace("state Waiting(n) {","state Waiting(n) after 1s => Alarm { on Alarm => enter Done"));
  assert.equal(timer.iteration.status,"open");
  assert.match(timer.iteration.reason,/alarm/);
  const cutoff = await run(poll.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
    .replaceAll("timeout: 1s","timeout: 1s, safe_until: 1000").replaceAll("Ready | TimedOut","Expired | Ready | TimedOut"));
  assert.equal(cutoff.iteration.status,"open");
  assert.match(cutoff.iteration.reason,/cutoff/);
});

test("check a saved certificate against ordinary decisions and independent gates",async t => {
  const {dir,file,run,machine} = fixture(t);
  const text = poll + "\ncontract { enforce reads on Api.read(sent) => sent == 0 }";
  const r = await run(text);
  const proof = closed(r);
  const fresh = await machine();
  const report = invoke(dir,gamma,["review",file,"--json"]);
  assert.equal(report.status,0,report.stderr);
  const result = JSON.parse(report.stdout).evidence.recurrence;
  const saved = closed(result);
  assert.deepEqual(checkIteration(gamma,fresh,saved),result.iteration.edges);
  const lines = [];
  printRecurrence(result,x=>lines.push(x));
  assert.match(lines.join("\n"),/any number of turns/);
  const edit = f => {
    const {digest,...data} = structuredClone(proof);
    f(data);
    return { ...data,digest:hash(JSON.stringify(data)) };
  };
  const verify = (c,p=fresh) => checkIteration(gamma,p,c);
  assert.throws(()=>verify({...proof,digest:"stale"}),/Changed/);
  assert.throws(()=>verify(edit(c=>c.word[1].state.value=1)),/does not close/);
  assert.throws(()=>verify(edit(c=>c.word[1].command.timeoutMs=2)),/does not close/);
  assert.throws(()=>verify(edit(c=>c.word[0].reply.tag="Ready")),/Another effect/);
  assert.throws(()=>verify(edit(c=>c.word.forEach(s=>{s.state.value=1; s.command.payload.id=1;}))),/Contract reads/);
  const mutate = step => ({ ...fresh,machine:{ ...fresh.machine,step } });
  assert.throws(()=>verify(proof,mutate((s,e,...args)=>{
    void e.attemptId;
    return fresh.machine.step(s,e,...args);
  })),/delivery ID/);
  assert.throws(()=>verify(proof,mutate((s,e,alloc,...args)=>{
    const d=fresh.machine.step(s,e,alloc,...args);
    d.outboxCmds[0].attemptId=2;
    return d;
  })),/does not close/);
  writeFileSync(file,text.replace("sent == 0","sent == 1"));
  assert.throws(()=>verify(proof),/changed/i);
});

test("the writer needs the same assigned caller, even when its state and request agree",async () => {
  const file = resolve(import.meta.dirname,"../exp4-payments/writer.gamma");
  const result = invoke(import.meta.dirname,gamma,["verify",file,"--automatic","--json"]);
  const proof = closed(await replayLoop(gamma,file,JSON.parse(result.stdout)));
  const probe = await program(gamma,file), fresh = await program(gamma,file,probe);
  const {digest,...data} = proof;
  const check = () => checkIteration(gamma,fresh,{...data,digest:hash(JSON.stringify(data))});
  assert.doesNotThrow(check);
  data.queue.head.payment.payee += "other";
  assert.throws(check,/Contract queued_item/);
  delete data.queue;
  assert.throws(check,/assigned queue/);
});

// All these tag traces look identical to the graph. Run all 128 actual
// projections with GAMMA_ALL_LABELS=1, or sample three per encoding and
// supply their same label-only shape for the rest in normal test runs.
test("review recovers different live periods and transient starts from one projected loop",async t => {
  const {dir,file} = fixture(t);
  for (const helper of [false,true]) {
    let proved = 0, finite = 0, adjusted = 0;
    for (let i=0; i<64; i++) {
      const {values,start,code} = pollTable(i,helper);
      writeFileSync(file,code);
      let report = guide();
      if (process.env.GAMMA_ALL_LABELS === "1" || [5,9,63].includes(i)) {
        const p = invoke(dir,gamma,["verify",file,"--automatic","--json"]);
        report = JSON.parse(p.stdout);
        const {cycleStart,trace} = report.automatic.conditionalProgress.activeLoopWithBoth;
        assert.equal(cycleStart,0);
        assert.deepEqual(trace.map(x=>x.event),["Init",answer,answer]);
      }
      const r = await reviewLoop(gamma,file,report);
      if (start < 0) {
        finite++;
        assert.equal(r.status,"unreplayed",code);
        continue;
      }
      proved++;
      const proof = closed(r);
      assert.equal(r.start,start);
      const expected = values.slice(start);
      const exact = start === 0 && 2 % expected.length === 0;
      assert.equal(!!r.adjusted,!exact);
      if (r.adjusted) {
        adjusted++;
        const {original} = r.adjusted;
        assert.deepEqual([original.start,original.period],[0,2]);
        assert.match(original.reason,/Live data changed/);
        assert.equal(r.period,expected.length);
      } else assert.equal(r.period,2);
      for (const [j,phase] of proof.word.entries()) {
        assert.equal(phase.state.value,expected[j % expected.length]);
        assert.equal(phase.command.payload.id,phase.state.value);
      }
    }
    assert.deepEqual([proved,finite,adjusted],[38,26,14]);
  }
});

test("adjusted review needs a new proof, including for pending command changes",async t => {
  const {run,dir,file} = fixture(t);
  const changed = body("send Api.read(1, timeout: 1s) stay Waiting(n)");
  assert.equal((await run(changed)).status,"unreplayed");
  const r = await reviewLoop(gamma,file,guide());
  assert.deepEqual(closed(r).word.map(x=>x.command.payload.id),[1]);
  assert.deepEqual([r.adjusted.start,r.adjusted.period],[1,1]);
  const hidden = body(`let a = send Api.read(1, timeout: 1s)
      if a < 17 { stay Waiting(n) } else { stay Waiting(1) }`);
  const later = await run(hidden,guide(1,1));
  assert.equal(later.status,"replayed");
  assert.equal(later.iteration.status,"open");
  assert.equal((await reviewLoop(gamma,file,guide())).status,"unreplayed");
  writeFileSync(file,pollTable(9,true).code);
  const cli = invoke(dir,gamma,["review",file,"--json"]);
  assert.equal(cli.status,0,cli.stderr);
  const result = JSON.parse(cli.stdout).evidence.recurrence;
  assert.deepEqual(closed(result).word.map(x=>x.state.value),[0,1,2]);
  const lines = [];
  printRecurrence(result,x=>lines.push(x));
  assert.match(lines.join("\n"),/3 replies/);
});
