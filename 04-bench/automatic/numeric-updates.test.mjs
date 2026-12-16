// node --test 04-bench/automatic/numeric-updates.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { numericUpdates,updateShort,updateFull } from "../../compiler/bin/model/numeric-updates.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dispatch = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
const set = "stay Collecting(round with { budget: change.cents })";
const decrease = dispatch.replace(set,"if change.cents < round.budget { "+set+" } else { stay Collecting(round) }");

async function check(t,source,kind) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-update-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"input.gamma");
  writeFileSync(file,source);
  const result = await numericUpdates(gamma,file,undefined,dir);
  if (!kind) return {result,file};
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.rows.length,1);
  const [row] = result.rows;
  assert.equal(row.status,"proved",row.reason??result.gaps.join(" "));
  assert.equal(row.kind,kind);
  const script = readFileSync(join(dir,result.proof.file),"utf8");
  assert.equal(hash(script),result.proof.digest);
  const rerun = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(rerun.status,0,rerun.stdout+rerun.stderr);
  assert.deepEqual(rerun.stdout.trim().split(/\s+/),[...row.cases.map(()=>"sat"),"unsat"]);
  assert.deepEqual(row.examples.map(x=>x.name).sort(),row.cases.toSorted());
  return {result,row,file};
}

test("a same-value rewrite, one-way change and timer reset have distinct effects",async t=>{
  const equivalent = dispatch.replace(set,"if change.cents == round.budget { stay Collecting(round) } else { "+set+" }");
  const reset = dispatch.replace(set,set.replace("stay","enter"));
  for (const source of [dispatch,equivalent,decrease,reset]) {
    const {row,result} = await check(t,source,source===decrease ? "decrease" : "replace");
    assert.deepEqual([row.input,row.key],["input.cents","saved.budget"]);
    assert.deepEqual(row.cases,["lower","equal","higher"]);
    for (const [i,x] of row.examples.entries()) {
      assert.deepEqual(x.prior,row.examples[0].prior);
      assert.equal(x.prior.state.value.budget,2);
      assert.deepEqual(x.trace.at(-1),{atMs:1000,event:{kind:"SetBudget",payload:{cents:i+1}}});
      assert.equal(x.final.state.value.budget,source===decrease && i===2 ? 2 : i+1);
      assert.deepEqual(x.prior.pending,[1,2]);
      assert.deepEqual(x.cancelled,source===reset ? [1,2] : []);
      assert.equal(x.timer.before.dueAtMs,10000);
      assert.equal(x.timer.after.dueAtMs,source===reset ? 11000 : 10000);
      assert.equal(x.timer.before.timerId!==x.timer.after.timerId,source===reset);
    }
    const text = updateFull(result).join("\n");
    if (source===reset) assert.match(text,/restarts even for the same value.*\n.*\n.*10000 → 11000.*2 pending/);
    if (source===decrease) assert.match(text,/Higher values leave budget unchanged.*\n.*2 with 3 → 2/);
    if (source===dispatch || source===equivalent) assert.match(text,/both increases and decreases/);
  }
});

const fader = expr=>`module Fader version 1
event { Adjust { gain_db: Int } }
states v1 { Playing { peak: Int } }
machine Level(cap: Int) {
  init(level: Int) => enter Playing { peak: level }
  state Playing(s) {
    on Adjust(k) => {
      let next = ${expr}
      stay Playing { peak: next }
    }
  }
}`;

test("signed clamp, configured ceiling, increasing-only and retained values",async t=>{
  const clipped = "if k.gain_db < -7 { -7 } else { if k.gain_db > 12 { 12 } else { k.gain_db } }";
  const {file,row,result} = await check(t,fader(clipped),"clamp");
  assert.deepEqual([row.low,row.high],[-7,12]);
  assert.match(updateShort(result)[0],/Adjust.gain_db with a floor of -7 and a ceiling of 12/);
  assert.equal(row.examples.find(x=>x.name==="floor").after,-7);
  assert.equal(row.examples.find(x=>x.name==="ceiling").after,12);
  // Independent runtime oracle beside the solver-selected values.
  const {bindings:{levelMachine:m}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>0});
  t.after(()=>db.close());
  const runner = createRunner(m,db,{execSend:assert.fail,execEmit:assert.fail});
  runner.create("radio",{level:20,cap:17});
  for (const [gainDb,want] of [[-Number.MAX_SAFE_INTEGER,-7],[-7,-7],[-6,-6],[11,11],[12,12],[Number.MAX_SAFE_INTEGER,12]]) {
    runner.dispatch("radio",{kind:"Adjust",payload:{gainDb}});
    assert.equal(runner.getState("radio").state.value.peak,want);
  }
  const limited = await check(t,fader("if k.gain_db > cap {cap} else {k.gain_db}"),"clamp");
  assert.equal(limited.row.high,"start.cap");
  const up = await check(t,fader("if k.gain_db > s.peak {k.gain_db} else {s.peak}"),"increase");
  assert.equal(up.row.examples.find(x=>x.name==="lower").after,2);
  const retained = await check(t,fader("s.peak"),"keep");
  assert(retained.row.examples.every(x=>x.before===x.after));
});

test("a rare exception, overflow or blocked launch cannot produce a review claim",async t=>{
  for (const expr of ["if k.gain_db == 2345678 {s.peak} else {k.gain_db}","k.gain_db + 1 - 1"]) {
    const {result} = await check(t,fader(expr));
    assert.equal(result.rows[0].status,"open");
    assert.deepEqual(updateShort(result),[]);
  }
  const guarded = dispatch+'\ncontract { enforce deny on Press.quote.pier(shop, job) => shop != "Pier" }\n';
  const {result,file} = await check(t,guarded);
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.rows[0].status,"conditional");
  assert.equal(result.rows[0].examples.length,0);
  assert.deepEqual(updateShort(result),[]);
  const stale = await numericUpdates(gamma,file,"different");
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/changed/);
});

test("changing an ignored increase or a live timer in the adapter invalidates the examples",async t=>{
  const proto = SqliteGammaStore.prototype, dispatchEvent = proto.dispatchEvent;
  for (const timer of [false,true]) {
    const mock = t.mock.method(proto,"dispatchEvent",function(m,id,e) {
      if (!timer && e.kind==="SetBudget" && e.payload.cents>2) e.payload.cents++;
      const answer = dispatchEvent.call(this,m,id,e);
      if (timer) this.db.exec("UPDATE timers SET due_at_ms=due_at_ms+1 WHERE status='Active'");
      return answer;
    });
    const {result} = await check(t,decrease);
    assert.equal(result.status,"disagreement",result.error);
    assert.match(result.disagreement,timer ? /alarms/ : /caller input/);
    mock.mock.restore();
  }
});
