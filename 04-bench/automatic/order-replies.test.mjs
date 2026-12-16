import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const timing = readFileSync(join(import.meta.dirname,"timing/safe.gamma"),"utf8");
const edit = condition => timing.replace("First(margin(b, a))","First(if "+condition+" { 0 } else { margin(b, a) })");

function setup(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-pair-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  return {file,dir,run:()=>orderSamples(gamma,file)};
}

// Do not use the symbolic model, scripted run, proposed schedule or
// calculated state as the oracle. Choose the two adapter completions
// ourselves, retaining the answer attached to each original attempt.
async function play(file,init,values,order,caller) {
  const {machine,views} = await program(gamma,file,await program(gamma,file));
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>0});
  const calls = [], replies = new Map();
  try {
    const runner = createRunner(machine,store,{
      execSend(c) {
        assert.ok(!replies.has(c.attemptId));
        calls.push(c);
        return new Promise(done=>replies.set(c.attemptId,done));
      },
    });
    runner.create("case",init);
    if (caller) runner.dispatch("case",caller);
    const pumping = runner.pump("case");
    await setImmediate();
    assert.deepEqual(calls.map(c=>c.attemptId),[1,2]);
    for (const i of order) { replies.get(i)(values[i-1]); await setImmediate(); }
    await pumping;
    const state = runner.getState("case").state;
    const rows = store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r=>r.status),["Settled","Settled"]);
    return {state,view:views.v1?.(state),calls};
  } finally { store.close(); }
}

test("two rare single-file races survive independent runner playback",async t=>{
  for (const sum of [undefined,60200,60202]) {
    const {file,dir,run} = setup(t,edit("b - a == 60000"+(sum ? " && a + b == "+sum : "")));
    const r = await run();
    assert.equal(r.status,"sampled",r.error);
    assert.equal(r.explored.compared,32);
    assert.equal(r.explored.different,0);
    const c = r.orderCheck;
    assert.equal(c.status,"checked",c.error);
    assert.equal(c.checks[0].status,"different");
    assert.equal(c.explored.executions,2);
    const [d] = r.differences;
    assert.equal(d.source,"replyOrder");
    assert.deepEqual(d.before.map(s=>s.event),d.after.map(s=>s.event).reverse());
    const [a,b] = d.before.map(s=>s.event.payload);
    assert.equal(b-a,60000);
    if (sum) assert.equal(b+a,sum);
    assert.deepEqual(d.change,{path:"views.v1.margin",before:60000,after:0});
    const values = [a,b].map(value=>({tag:"Clocked",value}));
    for (const [i,order] of [[1,2],[2,1]].entries()) {
      const result = await play(file,{heat:"final"},values,order);
      assert.deepEqual(result.calls.map(c=>c.payload.lane),[1,2]);
      assert.deepEqual(result.view,{result:"Lane 1",margin:i?0:60000});
    }
    if (sum===60200) {
      const text = invoke(dir,gamma,["review",file]).stdout;
      assert.match(text,/Order matters at 0ms in Timing for views.v1.margin/);
      assert.match(text,/Source-guided replies .*#1 100, .*#2 60100/);
    }
  }
});

test("a scoped launch proof has both a replay and independently repeatable checks",async t=>{
  const {file,dir} = setup(t,timing), out = join(dir,"review");
  const review = invoke(dir,gamma,["review",file,"--out",out]);
  assert.match(review.stdout,/Proved the same terminal state and fields in either order/);
  const report = JSON.parse(readFileSync(join(out,"report.json")));
  const c = report.evidence.orders.orderCheck;
  assert.equal(c.checks[0].status,"proved");
  assert.deepEqual(c.checks[0].example.calls.map(x=>x.attemptId),[1,2]);
  const script = readFileSync(join(out,"current",c.proof.file));
  assert.equal(createHash("sha256").update(script).digest("hex"),c.proof.digest);
  const solver = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(solver.status,0,solver.stderr);
  assert.deepEqual(solver.stdout.trim().split(/\r?\n/),["sat","unsat","sat","unsat","unsat"]);
  assert.deepEqual(c.proof.expected,solver.stdout.trim().split(/\r?\n/));
  // A consistently wrong winner can agree in both orders too.
  for (const condition of ["b > a","a > b"]) {
    const r = await setup(t,timing.replace("a < b",condition)).run();
    assert.equal(r.orderCheck.checks[0].status,"proved");
  }
});

const twin = `module Twin
version 1
type Reading = Int where self > 0 && self < 99999
external Desk { send readonly sample(slot: Int, timeout: Duration) -> Ready(Reading) | TimedOut }
states v1 { Waiting { seen: Bool, n: Reading } terminal Done(Int) terminal Manual }
machine Twin() uses Desk {
  init() => {
    send Desk.sample(1, timeout: 3s)
    send Desk.sample(2, timeout: 3s)
    enter Waiting { seen: false, n: 1 }
  }
  state Waiting(s) {
    on Desk.sample::Ready(x) => if s.seen {
      enter Done(if x - s.n == 17011 && x + s.n == 21211 { 1 } else { 0 })
    } else { stay Waiting { seen: true, n: x } }
    on Desk.sample::TimedOut => enter Manual
  }
}`;
const sum = twin.replace("if x - s.n == 17011 && x + s.n == 21211 { 1 } else { 0 }","x + s.n");

test("a repeated operation keeps each answer on its own attempt, also after a caller",async t=>{
  const later = twin.replace("states v1 {","event { Start }\nstates v1 { Cold")
    .replace("init() => {","init() => enter Cold\n  state Cold { on Start => {")
    .replace("  state Waiting(s) {","  }\n  state Waiting(s) {\n    ignore Start");
  for (const source of [twin,later]) {
    const {file,run} = setup(t,source), r = await run();
    assert.equal(r.orderCheck.checks[0].launch,source===twin);
    assert.equal(r.orderCheck.checks[0].status,"different");
    const [d] = r.differences;
    assert.deepEqual(d.before.map(s=>s.event.kind),["Desk.sample::Ready","Desk.sample::Ready"]);
    assert.deepEqual(d.before.map(s=>s.event.attemptId),[1,2]);
    assert.deepEqual(d.after.map(s=>s.event.attemptId),[2,1]);
    const values = d.before.map(s=>({tag:"Ready",value:s.event.payload}));
    assert.deepEqual(values.map(v=>v.value).sort((a,b)=>a-b),[2100,19111]);
    for (const [i,order] of [[1,2],[2,1]].entries()) {
      const result = await play(file,{},values,order,source===twin ? undefined : {kind:"Start"});
      assert.deepEqual(result.calls.map(c=>c.payload.slot),[1,2]);
      assert.equal(result.state.value,d.outcomes[i].result.value);
    }
  }
  const safe = await setup(t,sum).run();
  assert.equal(safe.orderCheck.checks[0].status,"proved");
});

test("hidden state, blocked inputs, cancellation, arithmetic failure and opaque results stay outside a proof",async t=>{
  const hidden = twin+'\nview v1 -> String { Waiting => "waiting" Done(n) => "done" Manual => "review" }\n';
  const blocked = twin+"\ncontract { enforce bounded on Desk.sample::Ready(slot,x) => x < 19000 }\n";
  const opaque = sum.replace("terminal Done(Int)","terminal Done(Option<Int>)").replace("Done(x + s.n)","Done(Some(x + s.n))");
  const overflow = timing.replace("slow - fast","(slow - fast) * 1000000000 / 1000000000");
  const cancel = timing.replace("stay Timing { hasLeft: true","enter Timing { hasLeft: true");
  const withEmit = sum.replace("external Desk","external Host { emit audit(code: Int) }\nexternal Desk")
    .replace("uses Desk","uses Desk, Host").replace("enter Done(x + s.n)","emit Host.audit(1) enter Done(x + s.n)");
  for (const code of [hidden,blocked,opaque,overflow,cancel,withEmit]) {
    const r = await setup(t,code).run(), c = r.orderCheck;
    assert.equal(c.status,"checked",c.error);
    assert.equal(c.checks[0].status,"open");
    if (code===hidden) assert.match(c.checks[0].reason,/identical public/);
    if (code===blocked) assert.ok(c.gaps.includes("ContractError"));
    if (code!==cancel) assert.deepEqual(r.differences,[]);
  }
});

test("matching but wrong adapter claims or changed saved rows cannot validate an order result",async t=>{
  const {run} = setup(t,sum);
  const store = SqliteGammaStore.prototype, claim = store.claimPendingOutbox;
  for (const side of ["adapter","saved"]) {
    let changed = 0;
    t.mock.method(store,"claimPendingOutbox",function(...args){
      const calls = claim.apply(this,args);
      for (const c of calls) if (c.attemptId===1) {
        if (side==="adapter") c.timeoutMs++;
        else this.db.prepare("UPDATE outbox SET payload_json=? WHERE instance_id=? AND attempt_id=?")
          .run('{"slot":8}',c.instanceId,c.attemptId);
        changed++;
      }
      return calls;
    });
    const r = await run();
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(r.orderCheck.status,"unverified");
    assert.match(r.orderCheck.error,/stored request and adapter call/);
    assert.ok(!r.orderCheck.checks.some(c=>c.status==="proved"));
  }
});
