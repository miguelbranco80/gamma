// node --test 04-bench/automatic/round-law.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { roundLaws,roundShort,roundFull } from "../../compiler/bin/model/round-law.mjs";
import { RefinementError,SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-round-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  return {file,dir,run:digest=>roundLaws(gamma,file,digest,dir)};
}

function solve(script) {
  const r = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8",timeout:10000});
  assert.ifError(r.error);
  assert.equal(r.status,0,r.stdout+r.stderr);
  return r.stdout.trim().split(/\s+/);
}

const batch = `
module PrintShop
version 1

type Sheets = Nat where self >= 1 && self <= 671
type Cases = Nat where self > 0
type Order { carton_count: Cases }
fn cartons(n: Sheets) -> Cases { (n + 36) / 37 }
external Depot {
  send pack(order: Order, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
event { Scan { number: Sheets, rush: Bool } }
states v1 { Open Sent terminal End }
machine Job() uses Depot {
  init() => enter Open
  state Open {
    on Scan(a) => {
      send Depot.pack(Order { carton_count: cartons(a.number) }, timeout: 1s)
      enter Sent
    }
  }
  state Sent {
    ignore Scan
    on Depot.pack::{Saved | TimedOut | UncertainCrash} => enter End
  }
}
`;

const formula = "(n + 36) / 37";
for (const [expression,rounding,divisor] of [
  [formula,"ceil",37],["1 + (n - 1) / 37","ceil",37],["n / 37","floor",37],
  ["1 + ((n - 1) / 5) / 7","ceil",35],
]) test("conditional request law for "+expression,async t=>{
  const {file,dir,run} = fixture(t,batch.replace(formula,expression));
  const {bindings:{jobMachine:m},digest} = await compile(gamma,file);
  const report = await run(digest), [row] = report.rows;
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(row.status,"proved",row.reason);
  assert.equal(report.digest,digest);
  assert.deepEqual([row.input,row.field,row.numerator,row.divisor,row.rounding],
    ["input.number","sent.order.carton_count",1,divisor,rounding]);
  const value = x=>Math[rounding](x/divisor);
  const sample = 2*divisor+1;
  assert.deepEqual(row.examples.map(e=>[e.x,e.y]),[[divisor,1],[2*divisor,2],[sample,value(sample)]]);
  assert(row.examples.every(e=>e.request.status==="Dispatched" && e.request.claimGen===1));
  assert(roundShort(report)[0].includes("If queued, Depot.pack.order.carton_count = "+rounding+"(input.number / "+divisor+")"));
  assert(roundFull(report)[1].includes(sample+" → "+value(sample)));
  const proof = readFileSync(join(dir,row.proof.file),"utf8");
  assert.equal(hash(proof),row.proof.digest);
  assert.deepEqual(row.proof.expected,["sat","sat","sat","unsat"]);
  assert.deepEqual(solve(proof),row.proof.expected);
  // Alter only the final conjecture. Preserve every route and all the
  // successful examples in the original certificate.
  const last = proof.indexOf("; Any exception");
  const changed = proof.slice(0,last)+proof.slice(last).replace("(* "+divisor+" x0_1)","(* "+(divisor+1)+" x0_1)");
  assert.notEqual(proof,changed);
  assert.deepEqual(solve(changed),["sat","sat","sat","sat"]);

  // Exhaust the declared input type independently of symbolic terms and
  // proposals. The floor edit is undefined before its first whole bundle.
  const ctx = m.extractContext({}), open = m.init({},assert.fail,0,ctx).nextState;
  for (let number=1;number<=671;number++) for (const rush of [false,true]) {
    const event = {kind:"Scan",payload:{number,rush}};
    m.protocol.event(event);
    const send = ()=>{
      const next = m.step(open,event,()=>1,0,ctx);
      m.protocol.decision(m.version,next,ctx);
      return next.outboxCmds.map(c=>c.payload);
    };
    if (!value(number)) assert.throws(send,RefinementError);
    else assert.deepEqual(send(),[{order:{cartonCount:value(number)}}]);
  }
});

const signed = `
module Sensor
version 1
type Reading = Int where self >= -337 && self <= 311
external Log {
  send write(ticks: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Pending terminal Done }
machine Meter(value: Reading) uses Log {
  init() => {
    send Log.write(value / 17, timeout: 1s)
    enter Pending
  }
  state Pending {
    on Log.write::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}
`;

const division = "value / 17";
for (const [expr,mode,n,d,f] of [
  [division,"trunc",1,17,Math.trunc],
  ["(value * -3) / 17","trunc",-3,17,Math.trunc],
  ["if value < 0 { value / 17 } else { (value + 16) / 17 }","ceil",1,17,Math.ceil],
  ["if value > 0 { value / 17 } else { (value - 16) / 17 }","floor",1,17,Math.floor],
  ["if value >= 0 { (value * 3 + 5) / 10 } else { (value * 3 - 4) / 10 }","nearest-ties-up",3,10,Math.round],
]) test("signed "+mode+" of "+n+"/"+d+" includes both signs and the zero crossing",async t=>{
  const {file,run} = fixture(t,signed.replace(division,expr));
  const report = await run(), [row] = report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual([row.input,row.rounding,row.numerator,row.divisor],["start.value",mode,n,d]);
  const {bindings:{meterMachine:m}} = await compile(gamma,file);
  for (let value=-337;value<=311;value++) {
    const args = {value};
    const next = m.init(args,()=>1,0,m.extractContext(args));
    assert.equal(next.outboxCmds[0].payload.ticks,f(value*n/d)||0);
  }
});

test("a large divisor and the entire safe integer domain",async t=>{
  const {file,run} = fixture(t,signed.replace("value: Reading","value: Int").replace(division,"value / 100000007"));
  const report = await run(), [row] = report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual([row.rounding,row.divisor],["trunc",100000007]);
  const {bindings:{meterMachine:m}} = await compile(gamma,file);
  for (const x of [0,1,100000006,100000007,100000008,Number.MAX_SAFE_INTEGER-1,Number.MAX_SAFE_INTEGER])
    for (const value of [x,-x]) {
      const args = {value};
      const cmd = m.init(args,()=>1,0,m.extractContext(args)).outboxCmds[0];
      assert.equal(BigInt(cmd.payload.ticks),BigInt(value)/100000007n);
    }
  assert.equal((await run("stale")).status,"unverified");
});

async function open(t,code) {
  const report = await fixture(t,code).run();
  assert.equal(report?.status,"analyzed",report?.error);
  assert.equal(report.rows[0].status,"open");
  assert.equal(report.rows[0].proof,undefined);
  assert.deepEqual(roundShort(report),[]);
  return report.rows[0];
}

test("a rare exception, alternate route or duplicate send can invalidate the whole handler",async t=>{
  await open(t,batch.replace(formula,"if n == 629 { 1 } else { "+formula+" }"));
  const call = batch.split("\n").find(s=>s.includes("send Depot.pack("));
  const second = call.replace("cartons(a.number)","7");
  const duplicate = batch.replace(call,call+"\n"+second);
  const alternate = batch.replace(call,"      if a.rush {\n"+call+"\n        enter Sent\n      } else {\n"+second)
    .replace("      enter Sent\n    }","      enter Sent }\n    }");
  for (const code of [duplicate,alternate]) assert.equal((await open(t,code)).lines.length,2);
});

test("exclude invalid signed rewrites, accidental endpoint ratios and exact-only sends",async t=>{
  await open(t,signed.replace(division,"(value + 16) / 17"));
  await open(t,batch.replace(formula,"let unused = n / 3\n  n + 1"));
  await open(t,batch.replace("send Depot.pack(","if a.number / 37 * 37 == a.number { send Depot.pack(")
    .replace("enter Sent","enter Sent } else { enter End }"));
});

test("projection alone cannot authorize a guarded or unreachable send",async t=>{
  const inaccessible = batch.replace("Open Sent","Open(Bool) Sent").replace("enter Open","enter Open(false)")
    .replace("state Open {","state Open(active) {").replace("send Depot.pack(","if active { send Depot.pack(")
    .replace("enter Sent","enter Sent } else { enter End }");
  const guard = batch+"\ncontract { enforce first on Depot.pack(p) => p.carton_count <= 1 }\n";
  for (const code of [inaccessible,guard]) assert.match((await open(t,code)).reason,/guarded SQLite/);
});

for (const layer of ["adapter","store"]) test("a changed "+layer+" payload suppresses the proof",async t=>{
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const rows = original.apply(this,args);
    if (rows.length && layer==="adapter") rows[0].payload.order.cartonCount++;
    else if (rows.length) this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.order.cartonCount',42)");
    return rows;
  });
  const report = await fixture(t,batch).run();
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(report.rows[0].status,"open");
  assert.match(roundShort(report)[0],/disagree/);
});

// Read the same small report an owner gets and audit its saved obligations.
for (const down of [false,true]) test("CLI shows the "+(down?"rejected launch and rounded-down":"rounded-up")+" request",t=>{
  const source=readFileSync(resolve(import.meta.dirname,"../grain/main.gamma"),"utf8");
  const {dir,file}=fixture(t,down ? source.replace("(kg + 99) / 100","kg / 100") : source);
  const r=spawnSync(gamma,["review",file,"--out","audit","--brief"],{cwd:dir,encoding:"utf8",timeout:95000});
  assert.ifError(r.error);
  assert.equal(r.status,down ? 1 : 0,r.stdout+r.stderr);
  if (down) {
    assert.match(r.stdout,/Refinement check failed for Spaces · received 0/);
    assert.match(r.stdout,/Replay .*start .*"kg":\d+/);
    assert.match(r.stdout,/If queued, Yard.reserve.spaces = floor\(start.kg \/ 100\) \(round down\)\. SQLite/);
  } else {
    assert.match(r.stdout,/If queued, Yard.reserve.spaces = ceil\(start.kg \/ 100\) \(round up\)\. SQLite/);
  }
  const report=JSON.parse(readFileSync(join(dir,"audit/report.json")));
  const [row]=report.evidence.rounding.rows;
  assert.equal(row.status,"proved");
  assert.equal(row.proof.file,"round-0.smt2");
  const script=readFileSync(join(dir,"audit/current",row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.deepEqual(solve(script),["sat","sat","sat","unsat"]);
  if (down) {
    const [first]=report.evidence.currentExpressions.firstFailure.trace;
    assert(first.init.kg>0 && first.init.kg<100);
    assert(r.stdout.includes(JSON.stringify(first.init)));
  }
});
