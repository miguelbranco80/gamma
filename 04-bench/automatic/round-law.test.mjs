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

// The selected size is a caller decision. The input count is from an
// earlier, validated provider reply, stored before that choice existed.
const stock = `
module Warehouse
version 1
type Pieces = Int where self >= 1 && self <= 173
type Total { items: Pieces }
fn boxes(q: Pieces, small: Bool) -> Int {
  if small { (q + 4) / 5 } else { (q + 7) / 8 }
}
external Rack {
  send readonly count(timeout: Duration) -> Found(Total) | TimedOut
}
external Dock {
  send ship(boxes: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
event { Pick { small: Bool } }
states v1 { Waiting Ready(Pieces) Sent terminal Done }
machine Pack() uses Rack, Dock {
  init() => {
    send Rack.count(timeout: 1s)
    enter Waiting
  }
  state Waiting {
    ignore Pick
    on Rack.count::Found(r) => enter Ready(r.items)
    on Rack.count::TimedOut => enter Done
  }
  state Ready(q) {
    on Pick(p) => {
      send Dock.ship(boxes(q, p.small), timeout: 1s)
      enter Sent
    }
  }
  state Sent {
    ignore Pick
    on Dock.ship::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}
`;

const small = "(q + 4) / 5", large = "(q + 7) / 8";
const edit = (a,b)=>stock.replace(small,a).replace(large,b);
for (const [a,b,first,second,shift] of [
  [small,large,"ceil","ceil",7],
  ["q / 5",large,"floor","ceil",7],
  [small,"(q + 4) / 8","ceil","nearest-ties-up",4],
  [small,"(q + 2) / 8","ceil","floor",2],
]) test("a stored reply and a later choice of "+a+" or "+b,async t=>{
  const {file,dir,run} = fixture(t,edit(a,b));
  const {bindings:{packMachine:m},digest} = await compile(gamma,file);
  const report = await run(digest), [row] = report.rows;
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.input,"saved");
  assert.equal(row.flag,"input.small");
  assert.deepEqual(row.source,{event:"Rack.count::Found",field:"input.items"});
  assert.deepEqual(row.cases.map(c=>[c.value,c.numerator,c.divisor,c.rounding,c.offset]),
    [[true,1,5,first,undefined],[false,1,8,second,shift===2 ? 2 : undefined]]);
  const [brief] = roundShort(report);
  assert(brief.length<=126,brief);
  const right = shift===7 ? "ceil(saved / 8)" : "floor((saved + "+shift+") / 8)";
  assert(brief.includes("Dock.ship.boxes = "+first+"(saved / 5) if input.small, else "+right),brief);
  assert.match(roundFull(report)[1],/saved = last handled Rack\.count::Found\.items/);

  const script = readFileSync(join(dir,row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.deepEqual(row.proof.expected,["unsat",...row.cases.flatMap(c=>c.examples.map(()=>"sat")),"unsat"]);
  assert.deepEqual(solve(script),row.proof.expected);
  // Refute the source of the saved value without affecting the handler.
  const badCopy = script.replace(/\(distinct (x\d+) \1\)/,"(distinct (+ $1 1) $1)");
  assert.deepEqual(solve(badCopy),["sat",...row.proof.expected.slice(1)]);
  const at = script.indexOf("; Any exception");
  assert(at>0);
  // Keep the witnesses, the selector and the other branch unchanged.
  for (const d of [5,8]) {
    const wrong = script.slice(0,at)+script.slice(at).replace("(* "+d+" x0_1)","(* "+(d+1)+" x0_1)");
    assert.deepEqual(solve(wrong),[...row.proof.expected.slice(0,-1),"sat"]);
  }

  // Count complete cartons plus a final carton at the indicated cutoff.
  // Exercise every reply and both choices using the actual bindings.
  const count = (x,pick)=>pick ? Math.floor(x/5)+Number(first==="ceil" && x%5!==0) :
    Math.floor(x/8)+Number(x%8>=8-shift);
  const ctx = m.extractContext({}), start = m.init({},()=>1,0,ctx).nextState;
  for (let items=1;items<=173;items++) {
    const reply = {kind:"Rack.count::Found",attemptId:1,claimGen:1,payload:{items}};
    m.protocol.event(reply);
    const ready = m.step(start,reply,()=>2,0,ctx).nextState;
    for (const small of [true,false]) {
      const event = {kind:"Pick",payload:{small}};
      const next = m.step(ready,event,()=>2,0,ctx);
      m.protocol.decision(m.version,next,ctx);
      assert.deepEqual(next.outboxCmds.map(c=>c.payload),[{boxes:count(items,small)}]);
    }
  }
  for (const c of row.cases) {
    const example = new Map(c.examples.map(e=>[e.x,e.y]));
    assert.equal(example.get(c.divisor),1);
    assert.equal(example.get(2*c.divisor),2);
    if (!c.value && shift!==7) {
      assert.equal(example.get(24-shift-1),2);
      assert.equal(example.get(24-shift),3);
    }
    for (const {x,y,request,trace} of c.examples) {
      assert.equal(trace[1].event.payload.items,x);
      assert.equal(trace[2].event.payload.small,c.value);
      assert.equal(request.status,"Dispatched");
      assert.equal(request.payload.boxes,y);
      assert.equal(y,count(x,c.value));
    }
  }
});

test("a selector can guard distinct send sites, with no literal divisor",async t=>{
  const send = x=>"send Dock.ship("+x+", timeout: 1s)\n      enter Sent";
  const half = "1 + (q - 1) / (1 + 1 + 1 + 1)";
  const branches = "if !p.small { "+send(half)+" } else { "+send("q / 5")+" }";
  const code = stock.replace(send("boxes(q, p.small)"),branches).replace(small,"q / 5");
  const {file,run} = fixture(t,code);
  const plan = JSON.parse(spawnSync(gamma,["__induction-plan",file],{encoding:"utf8"}).stdout);
  assert(!plan.constants.includes(4));
  const [row] = (await run()).rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.lines.length,2);
  assert.deepEqual(row.cases.map(c=>[c.value,c.divisor,c.rounding]),[[true,5,"floor"],[false,4,"ceil"]]);
  await open(t,code.replace(half,"if q == 161 { 1 } else { "+half+" }"));
  await open(t,code.replace(send(half),"send Dock.ship(42, timeout: 1s)\n      "+send(half)));
});

test("the short review keeps both rounded branches and the selector together",t=>{
  const {file,dir} = fixture(t,edit(small,"(q + 4) / 8"));
  const r = spawnSync(gamma,["review",file,"--brief","--out","audit"],{cwd:dir,encoding:"utf8",timeout:95000});
  assert.ifError(r.error);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const {evidence} = JSON.parse(readFileSync(join(dir,"audit/report.json")));
  const [line] = roundShort(evidence.rounding);
  assert(line.includes("ceil(saved / 5) if input.small, else floor((saved + 4) / 8)"));
  assert(r.stdout.split("\n").some(s=>s.trim()===line),r.stdout);
  const [,from] = roundShort(evidence.rounding);
  assert.match(from,/saved in Ready = last handled Rack\.count::Found\.items\. ceil rounds up\. floor rounds down\./);
  assert(r.stdout.split("\n").some(s=>s.trim()===from),r.stdout);
});

test("the reply label requires all writes to copy the same value",async t=>{
  for (const code of [
    stock.replace("Ready(r.items)","Ready(if r.items == 171 { 1 } else { r.items })"),
    stock.replace("TimedOut => enter Done","TimedOut => enter Ready(3)"),
  ]) {
    const report = await fixture(t,code).run(), [row] = report.rows;
    assert.equal(row.status,"proved",row.reason);
    assert.equal(row.source,undefined);
    assert(!roundFull(report).join("\n").includes("last handled"));
    assert(roundShort(report)[0].includes("ceil(saved / 5)"));
  }
  const noOp = stock.replace("Ready(r.items)","Ready(r.items + 0)").replace(large,small);
  const [row] = (await fixture(t,noOp).run()).rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.source.field,"input.items");
  assert.equal(row.flag,undefined);
  assert.equal(row.rounding,"ceil");
});

const tagged = stock.replace("ship(boxes: Int,","ship(boxes: Int, small: Bool,")
  .replace("boxes(q, p.small),","boxes(q, p.small), p.small,");
test("an enforcement blocking only the second selector prevents a partial proof",async t=>{
  const row = await open(t,tagged+"\ncontract { enforce small_only on Dock.ship(n, small) => small }\n");
  assert.match(row.reason,/guarded SQLite/);
  assert.equal(row.cases,undefined);
});

test("a changed adapter payload on the second selector invalidates the whole result",async t=>{
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const rows = original.apply(this,args);
    for (const r of rows) if (r.payload?.small===false) r.payload.boxes++;
    return rows;
  });
  const report = await fixture(t,tagged).run();
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(report.rows[0].status,"open");
  assert.equal(report.rows[0].proof,undefined);
  assert.match(roundShort(report)[0],/disagree/);
});

test("signed shifts and overflow remain conditional on a successful decision",async t=>{
  const select = "if direct { value / 17 } else { if value >= -2 { (value + 2) / 11 } else { (value - 8) / 11 } }";
  const code = signed.replace("value: Reading","value: Int, direct: Bool").replace(division,select);
  const {file,run} = fixture(t,code);
  const report = await run(), [row] = report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.flag,"start.direct");
  assert.deepEqual(row.cases.map(c=>[c.divisor,c.rounding,c.offset]),[[17,"trunc",undefined],[11,"floor",2]]);
  assert.match(roundShort(report)[0],/If queued/);
  const {bindings:{meterMachine:m}} = await compile(gamma,file);
  for (const value of [-Number.MAX_SAFE_INTEGER,-91,-13,-3,-2,-1,0,1,9,20,Number.MAX_SAFE_INTEGER]) {
    const run = direct=>{
      const args = {value,direct};
      return m.init(args,()=>1,0,m.extractContext(args)).outboxCmds[0].payload.ticks;
    };
    assert.equal(BigInt(run(true)),BigInt(value)/17n);
    if (Math.abs(value)===Number.MAX_SAFE_INTEGER) assert.throws(()=>run(false),{name:"ArithmeticError"});
    else assert.equal(run(false),Math.floor((value+2)/11));
  }
  await open(t,code.replace("(value - 8) / 11","(value + 2) / 11"));
});
