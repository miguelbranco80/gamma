// node --test 04-bench/automatic/scale-law.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { scaleLaws,scaleShort,scaleFull } from "../../compiler/bin/model/scale-law.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = `
module Quota
version 1
type Units = Nat where self > 0 && self <= 1234
type Allotment { first_bin: Units, second_bin: Units }

fn grant(q: Units, top: Units, cap: Units) -> Units {
  if top <= cap { q }
  else {
    let result = q * cap / top
    if result == 0 { 1 } else { result }
  }
}

external Broker {
  send allocate(plan: Allotment, timeout: Duration) -> Accepted | TimedOut | UncertainCrash
}
event {
  Order { part_a: Units, part_b: Units, flip_order: Bool }
}
states v1 { Open Requested terminal Ended }
machine Queue(low_rate: Bool) uses Broker {
  init() => enter Open
  state Open {
    on Order(o) => {
      let cap = if low_rate { 17 } else { 23 }
      let top = if o.part_a >= o.part_b { o.part_a } else { o.part_b }
      let a = grant(o.part_a, top, cap)
      let b = grant(o.part_b, top, cap)
      let plan = Allotment {
        first_bin: if o.flip_order { b } else { a },
        second_bin: if o.flip_order { a } else { b }
      }
      send Broker.allocate(plan, timeout: 1s)
      enter Requested
    }
  }
  state Requested {
    ignore Order
    on Broker.allocate::{Accepted | TimedOut | UncertainCrash} => enter Ended
  }
}
`;

function fixture(t,code) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-scale-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"unit.gamma");
  writeFileSync(file,code);
  return {file,dir,run:()=>scaleLaws(gamma,file,undefined,dir)};
}

function solve(script) {
  const r = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8",timeout:10000});
  assert.ifError(r.error);
  assert.equal(r.status,0,r.stdout+r.stderr);
  return r.stdout.trim().split(/\s+/);
}

for (const nearest of [false,true]) test("learn a pair of quotas with "+(nearest ? "ties up" : "rounding down"),async t=>{
  const code = nearest ? source.replace("q * cap / top","(q * cap + top / 2) / top") : source;
  const {file,dir,run} = fixture(t,code);
  const report = await run();
  assert.equal(report.status,"analyzed",report.error);
  const [row] = report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.fields,["sent.plan.first_bin","sent.plan.second_bin"]);
  assert.deepEqual(row.input,["input.part_a","input.part_b"]);
  assert.deepEqual(row.limit,{flag:"start.low_rate",yes:17,no:23});
  assert.equal(row.minimum,1);
  assert.equal(row.swap,"input.flip_order");
  assert.equal(row.rounding,nearest ? "nearest-ties-up" : "down");
  const script = readFileSync(join(dir,row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.deepEqual(row.proof.expected,[...Array(16).fill("sat"),"unsat"]);
  assert.deepEqual(solve(script),row.proof.expected);
  const damaged = script.replace(/(define-fun cap .* 17 )23\)/,(_,prefix)=>prefix+"24)");
  assert.notEqual(script,damaged);
  assert.deepEqual(solve(damaged),Array(17).fill("sat"));
  assert.equal(row.examples.length,16);
  assert(row.examples.every(e=>e.request.status==="Dispatched" && e.request.claimGen===1));
  assert.match(scaleShort(report).join("\n"),/Swap if input.flip_order.*17 if start.low_rate, otherwise 23/);
  assert.match(scaleFull(report).at(-1),nearest ? /34, 3 → 2, 17/ : /34, 3 → 1, 17/);

  // Independent oracle and inputs, exercising SQLite without any plan,
  // candidate generator, or symbolic replay. Small integers keep the
  // ordinary floating point comparisons exact at every half boundary.
  const {bindings:{queueMachine:m}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  t.after(()=>db.close());
  const runner = createRunner(m,db,{execEmit:assert.fail,execSend:assert.fail});
  let n=0;
  for (const flipOrder of [true,false]) for (const lowRate of [true,false]) {
    const cap = lowRate ? 17 : 23;
    const samples = row.examples.filter(e=>e.event.payload.flipOrder===flipOrder && e.init.init.lowRate===lowRate);
    assert.deepEqual(samples.map(e=>e.kind).sort(),["below","boundary","half","minimum"]);
    for (const [partA,partB] of [[1,1],[14,cap],[cap+1,11],[23,57],[34,3],[3,34],[5,46],[1234,1],[411,411]]) {
      const id = String(++n);
      runner.create(id,{lowRate});
      runner.dispatch(id,{kind:"Order",payload:{partA,partB,flipOrder}});
      const record = db.db.prepare("SELECT payload_json FROM outbox WHERE instance_id=? AND kind='Broker.allocate'").get(id);
      const divisor = Math.max(cap,partA,partB);
      const round = nearest ? Math.round : Math.floor;
      const [a,b] = [partA,partB].map(x=>Math.max(1,round(x*cap/divisor)));
      assert.deepEqual(JSON.parse(record.payload_json).plan,{firstBin:flipOrder ? b:a,secondBin:flipOrder ? a:b});
    }
  }
});

test("different cap, larger clamp and reversed fixed pairing are recovered",async t=>{
  const code = source.replace("if low_rate { 17 } else { 23 }","31")
    .replace("result == 0 { 1 }","result < 4 { 4 }")
    .replace("if o.flip_order { b } else { a }","b").replace("if o.flip_order { a } else { b }","a");
  const report = await fixture(t,code).run(), [row] = report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.limit,31);
  assert.equal(row.minimum,4);
  assert.equal(row.swap,undefined);
  assert.deepEqual(row.input,["input.part_b","input.part_a"]);
  assert.deepEqual(row.proof.expected,["sat","sat","sat","sat","unsat"]);
  assert.doesNotMatch(scaleShort(report).join("\n"),/Swap|low_rate/);
});

test("reject an unprobed exception and even a failed calculation with unchanged outputs",async t=>{
  const rare = "if o.part_a == 1193 && o.part_b == 71";
  for (const code of [
    source.replace("grant(o.part_b, top, cap)",rare+" { 9 } else { grant(o.part_b, top, cap) }"),
    source.replace("let plan =", "let unused = 1 / ("+rare+" { 0 } else { 1 })\n      let plan ="),
  ]) {
    const report = await fixture(t,code).run();
    const [row] = report.rows;
    assert.equal(row.status,"open");
    assert.match(row.reason,/Could not certify/);
    assert.equal(row.proof,undefined);
    assert.deepEqual(scaleShort(report),[]);
  }
});

test("a missing clamp or blocked example never becomes a proof",async t=>{
  for (const code of [
    source.replace("if result == 0 { 1 } else { result }","result"),
    source+"\ncontract { enforce small on Broker.allocate(a) => a.first_bin < 23 }\n",
  ]) {
    const {run,file} = fixture(t,code);
    const report = await run();
    assert.equal(report.status,"analyzed",report.error);
    assert.equal(report.rows[0].status,"open");
    assert.deepEqual(scaleShort(report),[]);
    assert.equal((await scaleLaws(gamma,file,"stale")).status,"unverified");
  }
});

for (const place of ["SQLite","adapter"]) test("corrupting the "+place+" request suppresses the law",async t=>{
  const proto = SqliteGammaStore.prototype, claim = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const group = claim.apply(this,args);
    if (place==="adapter") group[0].payload.plan.firstBin=13;
    else this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.plan.firstBin',13)");
    return group;
  });
  const report = await fixture(t,source).run();
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(report.rows[0].status,"open");
  assert.match(scaleShort(report)[0],/disagree/);
});

test("request fields have independent proofs when the state search exceeds its budget",t=>{
  // Unused terminal states exceed the induction budget without affecting
  // this allocation. The unconditional ratio also covers small orders.
  const extra = Array.from({length:96},(_,i)=>"terminal Spare"+i).join(" ");
  const code = source.replace("terminal Ended","terminal Ended "+extra)
    .replace(/  if top <= cap[^]*?\n}/,`  let target = if top < cap { top } else { cap }
  let result = q * target / top
  if result == 0 { 1 } else { result }
}`)
    .replace("second_bin: Units }","second_bin: Units, lane: String }")
    .replace("second_bin: if", 'lane: if o.flip_order { "express" } else { "regular" }, second_bin: if');
  function inspect(source,status) {
    const {file,dir} = fixture(t,source);
    const run = spawnSync(gamma,["review",file,"--brief","--out","proof"],{cwd:dir,encoding:"utf8",timeout:90000});
    assert.ifError(run.error);
    assert.equal(run.status,status==="failed" ? 1 : 0,run.stdout+run.stderr);
    const report = JSON.parse(readFileSync(join(dir,"proof/report.json")));
    assert.equal(report.status,status);
    const {currentInduction:induction,currentExecutions:runs,scaling,textChoices} = report.evidence;
    assert.equal(induction.status,"unverified");
    assert.match(induction.error,/budget exceeded/);
    assert.equal(induction.proof,undefined);
    assert.equal(runs.explored.induction,undefined);
    assert.equal(induction.digest,runs.program.digest);
    for (const result of [scaling,textChoices]) {
      assert.equal(result.digest,induction.digest);
      assert.equal(result.status,"analyzed",result.error);
      const [row] = result.rows;
      if (row.status!=="proved") continue;
      const script = readFileSync(join(dir,"proof/current",row.proof.file),"utf8");
      assert.equal(hash(script),row.proof.digest);
      assert.deepEqual(solve(script),row.proof.expected);
    }
    return {size:scaling.rows[0],label:textChoices.rows[0],text:run.stdout};
  }
  const good = inspect(code,"analyzed");
  assert.equal(good.size.status,"proved",good.size.reason);
  assert.equal(good.size.examples.length,16);
  assert.equal(good.label.status,"proved",good.label.reason);
  assert.equal(good.label.histories.length,2);
  assert.match(good.text,/17 if start.low_rate, otherwise 23/);
  assert.match(good.text,/"express" if flip_order, else "regular"/);
  assert.doesNotMatch(good.text,/Proved queue limits/);

  const guard = inspect(code+'\ncontract { enforce regular on Broker.allocate(x) => x.lane == "regular" }\n',"analyzed");
  assert.equal(guard.size.status,"open");
  assert.equal(guard.label.status,"open");
  assert.match(guard.label.reason,/SQLite/);

  const broken = inspect(code.replace("if result == 0 { 1 } else { result }","result"),"failed");
  assert.equal(broken.size.status,"open");
  assert.equal(broken.label.status,"proved",broken.label.reason);
});
