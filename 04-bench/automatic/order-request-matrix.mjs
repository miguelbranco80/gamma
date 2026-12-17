// Two one-bit measurements, four choices of answers, both orders.
// Check each stored history independently, then challenge the source
// comparison with every possible final queue and integer endpoint.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile, same } from "../../compiler/bin/model/load.mjs";
import { orderSamples } from "../../compiler/bin/model/order-samples.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir = mkdtempSync(join(tmpdir(),"gamma-orders-"));
const tally = {programs:0,histories:0,different:0,proved:0,differentHistory:0};
const orders = [[1,2],[2,1]];

function source({extra,restart,finish,op}) {
  const read = lane=>`on Scale.read.${lane}::Value(x) => {
      if s.seen {
        send Sink.save(s.v ${op} x,timeout: 2s)
        ${finish ? "enter Pending" : "stay Waiting(s)"}
      } else {
        ${extra==="both" || extra===lane ? "send Sink.save(x,timeout: 2s)" : ""}
        ${restart && lane==="a" ? "enter" : "stay"} Waiting(Row {seen:true,v:x})
      }
    }
    on Scale.read.${lane}::TimedOut => enter Done`;
  return `module Weights
version 1
type Bit = Int where self >= 0 && self <= 1
type Row {seen:Bool,v:Bit}
external Scale { send readonly read(timeout:Duration) -> Value(Bit) | TimedOut lanes(a,b) }
external Sink { send save(n:Int,timeout:Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Waiting(Row) Pending terminal Done }
machine Weights uses Scale,Sink {
  init() => {
    send Scale.read.a(timeout:2s)
    send Scale.read.b(timeout:2s)
    enter Waiting(Row {seen:false,v:0})
  }
  state Waiting(s) {
    ${read("a")}
    ${read("b")}
    on Sink.save::{Saved | TimedOut | UncertainCrash} => enter Done
  }
  state Pending { on Sink.save::{Saved | TimedOut | UncertainCrash} => enter Done }
}`;
}

async function run(machine,values,order) {
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"matrix",nowMs:()=>0});
  const answer = new Map();
  const runner = createRunner(machine,store,{
    execSend(c) { return new Promise(done=>answer.set(c.attemptId,done)); },
  });
  try {
    runner.create("test",{});
    const round = runner.pump("test");
    await setImmediate();
    assert.deepEqual([...answer.keys()],[1,2]);
    for (const id of order) { answer.get(id)({tag:"Value",value:values[id-1]}); await setImmediate(); }
    await round;
    tally.histories++;
    const rows = store.db.prepare("SELECT attempt_id AS id,status,payload_json FROM outbox WHERE attempt_id>2 ORDER BY id").all();
    return rows.map(r=>({id:r.id,status:r.status,n:JSON.parse(r.payload_json).n}));
  } finally { store.close(); }
}

function expected({extra,restart,finish,op},values,[first,second]) {
  const x = values[first-1], y = values[second-1], rows = [];
  if (extra==="both" || (first===1 && extra==="a")) rows.push({id:3,status:"Pending",n:x});
  if (restart && first===1) return rows;
  if (finish && rows.length) rows[0].status = "Cancelled";
  rows.push({id:3+rows.length,status:"Pending",n:op==="+" ? x+y : x-y});
  return rows;
}

const pending = rows=>rows.filter(r=>r.status==="Pending").map(r=>r.n);
async function check(options) {
  const file = join(dir,++tally.programs+".gamma");
  writeFileSync(file,source(options));
  const {bindings:{weightsMachine:m}} = await compile(gamma,file);
  const numbers = new Set();
  let different = false, history = false;
  for (const a of [0,1]) for (const b of [0,1]) {
    const rows = orders.map(order=>expected(options,[a,b],order));
    for (const [i,order] of orders.entries()) assert.deepEqual(await run(m,[a,b],order),rows[i]);
    const [left,right] = rows.map(pending);
    for (const n of [...left,...right]) numbers.add(n);
    different ||= !same(left,right);
    history ||= !same(rows[0],rows[1]);
  }
  const {requests} = (await orderSamples(gamma,file)).orderCheck;
  const row = requests.checks[0];
  assert.equal(row.status,different ? "different" : "proved",JSON.stringify(options));
  const inputs = row.example.pair.map(s=>s.event.payload);
  for (const [i,order] of orders.entries()) {
    const want = expected(options,inputs,order), actual = row.example.orders[i];
    assert.deepEqual(actual.requests.map(r=>r.payload.n),pending(want));
    assert.deepEqual(actual.issued,want.map(r=>({attemptId:r.id,kind:"Sink.save",status:r.status,
      payload:{n:r.n},readonly:false,timeoutMs:2000,safeUntilMs:null})));
  }
  const range = requests.ranges.rows[0];
  assert.equal(range.status,"proved",JSON.stringify({options,reason:range.reason,explored:requests.ranges.explored}));
  assert.deepEqual([range.lower?.value,range.upper?.value],[Math.min(...numbers),Math.max(...numbers)]);
  if (different) tally.different++;
  else { tally.proved++; if (history) tally.differentHistory++; }
}

try {
  for (const extra of ["none","both","a"]) for (const restart of [false,true])
    for (const finish of [false,true]) for (const op of ["+","-"]) await check({extra,restart,finish,op});
  console.log(tally);
  assert.equal(tally.histories,192);
  assert.equal(tally.proved,4);
  assert.equal(tally.different,20);
  assert.equal(tally.differentHistory,2);
} finally { rmSync(dir,{recursive:true,force:true}); }
