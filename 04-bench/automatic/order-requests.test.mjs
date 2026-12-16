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
import { refineEndpoint } from "../../compiler/bin/model/order-ranges.mjs";
import { solve } from "../../compiler/bin/model/source-prefix.mjs";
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

test("prove and reach both endpoints, then try their neighbors independently in both orders",async t=>{
  const {dir,file} = setup(t);
  const job = {cut:"episode",english:"en",french:"fr"};
  for (const [id,min,max] of [["base",-120,120],["s08",-129,129],["s09",-120,120],["s11",-80,120]]) {
    const r = await orderSamples(gamma,file(id),id==="s08" ? dir : undefined);
    const requests = r.orderCheck.requests;
    const {rows,proof,explored,limits} = requests.ranges;
    assert.ok(explored.solverCalls<=limits.solverCalls);
    const row = rows[0];
    assert.equal(row.status,"proved",JSON.stringify(row));
    assert.deepEqual([row.operation,row.field,row.lower.value,row.upper.value],["Feed.attach","shift",min,max]);
    for (const point of [row.lower,row.upper]) {
      assert.deepEqual(point.orders.map(o=>o[0].payload.shift),[point.value,point.value]);
    }
    assert.equal(proof.parent,requests.proof.digest);
    assert.deepEqual(proof.expected,["sat","unsat","sat","unsat"]);
    if (id==="s08") {
      const bytes = readFileSync(join(dir,proof.file));
      assert.equal(hash(bytes),proof.digest);
      const z = spawnSync("z3",["-in","-smt2"],{input:bytes,encoding:"utf8"});
      assert.equal(z.status,0,z.stderr);
      assert.deepEqual(z.stdout.trim().split(/\r?\n/),proof.expected);
      assert.match(invoke(dir,gamma,["review",file(id)]).stdout,/Feed.attach.shift has minimum -129 and maximum 129/);
    }
    const {bindings:{captionsMachine:m}} = await compile(gamma,file(id));
    for (const shift of [min-1,min,max,max+1]) for (const order of [[1,2],[2,1]]) {
      const values = ["en","fr"].map((file,i)=>({tag:"Found",value:{cut:job.cut,file,at:i?500:500+shift}}));
      const actual = await run(m,job,values,order);
      if (shift===min || shift===max) assert.equal(actual.payload.shift,shift);
      else assert.equal(actual.kind,undefined);
    }
  }
});

test("a plausible interior point must survive an exclusion check or be corrected",()=>{
  const run = script=>solve(script,{bytes:1<<20});
  const score = "(declare-const score Int)\n";
  const square = score+"(assert (<= (* score score) 14400))\n";
  for (const dir of [-1,1]) {
    assert.equal(refineEndpoint(run,square,dir,dir*111),dir*120);
    assert.throws(()=>refineEndpoint(run,square,dir,dir*121),/Unattained/);
    assert.throws(()=>refineEndpoint(run,score,dir,0),/No exclusion/);
    assert.throws(()=>refineEndpoint(()=>"sat\nunknown",square,dir,dir*111),/Inconclusive/);
  }
});

test("a symbolic endpoint missed by the actual adapters stays open",async t=>{
  const {file} = setup(t);
  const text = readFileSync(file("base"),"utf8").replaceAll("french, shift, safe_until:",
    "french, if now >= w.deadline - 1ms { 999 } else { shift }, safe_until:");
  writeFileSync(file("late"),text);
  const requests = (await orderSamples(gamma,file("late"))).orderCheck.requests;
  assert.equal(requests.checks[0].status,"proved");
  const {rows,proof} = requests.ranges;
  assert.equal(rows[0].status,"open");
  assert.match(rows[0].reason,/Endpoint did not replay/);
  assert.equal(rows[0].upper,undefined);
  assert.equal(proof,undefined);
});

test("a mutation only at the upper endpoint still invalidates the evidence",async t=>{
  const {file} = setup(t);
  const store = SqliteGammaStore.prototype, original = store.dispatchEvent;
  let changed = 0;
  t.mock.method(store,"dispatchEvent",function(...args) {
    const result = original.apply(this,args);
    changed += this.db.prepare("UPDATE outbox SET timeout_ms=17 WHERE json_extract(payload_json,'$.shift')=120").run().changes;
    return result;
  });
  const c = (await orderSamples(gamma,file("base"))).orderCheck;
  assert.ok(changed);
  assert.equal(c.status,"unverified");
  assert.match(c.error,/stored request and adapter call/);
  assert.equal(c.requests?.ranges,undefined);
});

test("an interval can have holes and apply only to the order that actually queues work",async t=>{
  const {file} = setup(t);
  const text = readFileSync(resolve(import.meta.dirname,"scales.gamma"),"utf8")
    .replace("divert(safe_until: Instant","divert(constant: Int, twice: Int, unused: Int, safe_until: Instant")
    .replace("divert(safe_until: w","divert(3, n * 2, n, safe_until: w")
    .replace("n != 3127","n < -7 || n > 5");
  writeFileSync(file("scales"),text);
  const result = await orderSamples(gamma,file("scales"));
  const {rows,proof,gaps,limits,explored} = result.orderCheck.requests.ranges;
  assert.deepEqual(rows.map(r=>[r.field,r.lower.value,r.upper.value]),[["constant",3,3],["twice",-14,10]]);
  assert.ok(gaps.includes("fields") && rows.length===limits.fields);
  assert.ok(explored.solverCalls<=limits.solverCalls);
  assert.equal(proof.expected.length,8);
  for (const r of rows) assert.deepEqual(r.lower.orders[1],[]);
  const {bindings:{parcelMachine:m}} = await compile(gamma,file("scales"));
  const actual = [];
  for (let n=-7; n<=5; n++) {
    const values = [3127,n].map(value=>({tag:"Weight",value}));
    actual.push((await run(m,{},values,[1,2])).payload.twice);
  }
  assert.equal(Math.min(...actual),-14);
  assert.equal(Math.max(...actual),10);
  assert.ok(!actual.includes(1));
});
