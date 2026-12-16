import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const subtitle = resolve(import.meta.dirname,"../auto-holdout/field/subtitle");
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-orders-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const folder = join(dir,"scripts");
  const built = spawnSync(process.execPath,[join(subtitle,"prepare.mjs"),folder],{encoding:"utf8"});
  assert.equal(built.status,0,built.stderr);
  return {dir,file:id=>join(folder,id+".gamma")};
}

// Choose both the data and arrival order independently of the model.
// Keep both attempts in flight, then read the actual command after the
// second delivery. No pump is allowed to dispatch a third request.
async function run(machine,init,answers,order) {
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>0});
  const waiting = new Map();
  const runner = createRunner(machine,store,{
    execSend(c) {
      const f = Promise.withResolvers();
      waiting.set(c.attemptId,f.resolve);
      return f.promise;
    },
  });
  try {
    runner.create("case",init);
    const round = runner.pump("case");
    await setImmediate();
    assert.deepEqual([...waiting.keys()],[1,2]);
    for (const id of order) { waiting.get(id)(answers[id-1]); await setImmediate(); }
    await round;
    const rows = store.db.prepare("SELECT status,kind,payload_json AS body FROM outbox ORDER BY attempt_id").all();
    return {statuses:rows.map(r=>r.status),kind:rows[2]?.kind,payload:rows[2] && JSON.parse(rows[2].body)};
  } finally { store.close(); }
}

test("a guarded launch with a timer can prove equal pending commands without proving the result",async t=>{
  const {dir,file} = setup(t);
  for (const id of ["base","s01","s03","s08","s11"]) {
    const r = await orderSamples(gamma,file(id),id==="base" ? dir : undefined);
    const c = r.orderCheck;
    assert.equal(c.status,"checked",c.error);
    assert.equal(c.checks[0].status,"open");
    const {checks,proof} = c.requests;
    const row = checks[0];
    assert.equal(row.status,"proved",JSON.stringify(row));
    assert.deepEqual(proof.expected.slice(row.check,row.check+2),["sat","unsat"]);
    const [a,b] = row.example.orders;
    assert.equal(a.requests[0].kind,"Feed.attach");
    assert.deepEqual(a.requests,b.requests);
    assert.ok(!checks.slice(1).some(x=>x.status==="proved"));
    if (id!=="base") continue;
    const bytes = readFileSync(join(dir,proof.file));
    assert.equal(hash(bytes),proof.digest);
    const z = spawnSync("z3",["-in","-smt2"],{input:bytes,encoding:"utf8"});
    assert.equal(z.status,0,z.stderr);
    assert.deepEqual(z.stdout.trim().split(/\r?\n/),proof.expected);
  }
});

test("a retired read and a reversed sign give concrete, distinct differences on the same two replies",async t=>{
  const {dir,file} = setup(t);
  const job = {cut:"episode",english:"en",french:"fr"};
  const answers = ["en","fr"].map((file,i)=>({tag:"Found",value:{cut:job.cut,file,at:i?70:40}}));
  for (const id of ["base","s05","s07"]) {
    const {bindings:{captionsMachine:m}} = await compile(gamma,file(id));
    const a = await run(m,job,answers,[1,2]), b = await run(m,job,answers,[2,1]);
    assert.deepEqual(b,{statuses:["Settled","Settled","Pending"],kind:"Feed.attach",payload:{...job,shift:-30}});
    if (id==="base") { assert.deepEqual(a,b); continue; }
    const r = await orderSamples(gamma,file(id));
    const {example,change,status} = r.orderCheck.requests.checks[0];
    assert.equal(status,"different");
    assert.deepEqual(example.calls.map(c=>[c.attemptId,c.atMs]),[[1,0],[2,0]]);
    const text = invoke(dir,gamma,["review",file(id)]).stdout;
    if (id==="s05") {
      assert.deepEqual(a.statuses,["Settled","Cancelled"]);
      assert.equal(change.path,"requests[0]");
      assert.equal(example.orders[0].attempts[1].status,"retired");
      assert.equal(example.orders[1].requests[0].kind,"Feed.attach");
      assert.match(text,/retires reply #2, leaves no request/);
    } else {
      assert.deepEqual(a.payload,{...job,shift:30});
      assert.equal(change.path,"requests[0].payload.shift");
      assert.equal(change.before,-change.after);
      assert.notEqual(change.before,0);
      assert.match(text,/Order matters at 0ms in Checking for requests\[0\].payload.shift/);
    }
  }
});

test("the complete comparison includes dispatch settings and refuses ambiguous launches",async t=>{
  const {file} = setup(t);
  const source = readFileSync(file("base"),"utf8");
  for (const [from,to,field] of [
    ["timeout: 4s","timeout: 5s","timeoutMs"],
    ["safe_until: w.deadline","safe_until: w.deadline + 1ms","safeUntilMs"],
    ["french { enter Held }","french { enter Checking(Check { deadline:now + 12s,other:None }) }",null],
  ]) {
    writeFileSync(file("edit"),source.replace(from,to));
    const c = (await orderSamples(gamma,file("edit"))).orderCheck;
    const row = c.requests.checks[0];
    if (field) assert.equal(row.change.path,"requests[0]."+field);
    else {
      assert.equal(row.status,"open");
      assert.match(row.reason,/Ambiguous launch/);
    }
  }
  const opaque = source.replace("shift: Int,\n","shift: Option<Int>,\n")
    .replaceAll("french, shift, safe_until:","french, Some(shift), safe_until:");
  writeFileSync(file("edit"),opaque);
  const row = (await orderSamples(gamma,file("edit"))).orderCheck.requests.checks[0];
  assert.equal(row.status,"open");
  assert.match(row.reason,/unsupported field/);
});

test("a second app queues a diversion in one order and retires the other read in reverse",async ()=>{
  const file = resolve(import.meta.dirname,"scales.gamma");
  const r = await orderSamples(gamma,file);
  const row = r.orderCheck.requests.checks[0];
  assert.equal(row.status,"different");
  assert.deepEqual(row.example.pair.map(s=>s.event.payload),[3127,3127]);
  const {bindings:{parcelMachine:m}} = await compile(gamma,file);
  const replies = [1,2].map(()=>({tag:"Weight",value:3127}));
  assert.equal((await run(m,{},replies,[1,2])).kind,"Belt.divert");
  assert.deepEqual((await run(m,{},replies,[2,1])).statuses,["Cancelled","Settled"]);
});

test("Pi preserves its new read across a stay, while payout has three real cancellation differences",async ()=>{
  const run = file=>orderSamples(gamma,resolve(import.meta.dirname,"..",file));
  const pi = await run("exp7-pi/driver/parallel.gamma");
  const row = pi.orderCheck.requests.checks[0];
  assert.equal(row.status,"proved");
  for (const o of row.example.orders) assert.deepEqual(o.requests.map(r=>r.kind),["Api.next"]);
  const payout = await run("exp2-payout/payout.gamma");
  const rows = payout.orderCheck.requests.checks;
  assert.equal(rows.length,3);
  for (const r of rows) assert.equal(r.status,"different");
  assert.deepEqual(rows.map(r=>r.example.orders.map(o=>o.requests.map(x=>x.kind))),[
    [[],["Checks.cancel_budget"]],
    [["Checks.cancel_compliance"],[]],
    [["Checks.cancel_compliance"],["Checks.cancel_budget"]],
  ]);
});

test("a wrong adapter or a changed final queue in both orders invalidates the evidence",async t=>{
  const {file} = setup(t);
  const store = SqliteGammaStore.prototype;
  for (const name of ["claimPendingOutbox","dispatchEvent"]) {
    const original = store[name];
    t.mock.method(store,name,function(...args) {
      const result = original.apply(this,args);
      if (name==="claimPendingOutbox") for (const claim of result) claim.timeoutMs++;
      else this.db.prepare("UPDATE outbox SET timeout_ms=17 WHERE attempt_id=3").run();
      return result;
    });
    const c = (await orderSamples(gamma,file("base"))).orderCheck;
    t.mock.restoreAll();
    assert.equal(c.status,"unverified");
    assert.match(c.error,/stored request and adapter call/);
    assert.ok(!c.requests?.checks.some(x=>x.status==="proved"));
  }
});
