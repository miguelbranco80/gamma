import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {balanceContrast,findBalanceContrast,checkedBalanceContrast} from "../../compiler/bin/model/balance-contrast.mjs";
import {balanceContrastLines,shortBalanceContrast} from "../../compiler/bin/model/balance-contrast-text.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {variants} from "./headsets/cases.mjs";

async function compare(t,source) {
  const {file}=fixture(t,source);
  const {digest}=inductionPlan(gamma,file);
  const report=await findBalanceContrast(gamma,file,digest);
  assert.ok(["sampled","open"].includes(report?.status),report?.error);
  const row=checkedBalanceContrast(report,digest);
  assert.deepEqual(checkedBalanceContrast(JSON.parse(JSON.stringify(report)),digest),
    row && JSON.parse(JSON.stringify(row)));
  return {report,row};
}

test("the old count disappears at the wait or at its reply in four of ten programs",async t=>{
  const found=[];
  for (const [name,source] of Object.entries(variants)) {
    const {report,row}=await compare(t,source);
    if (!row) {
      assert.equal(report.status,"open",name);
      assert.ok(report.explored.paths>0);
      continue;
    }
    const {left,right,result}=row;
    found.push([name,result.sameWait]);
    const [a,b]=[left.inputs[2].event.payload,right.inputs[2].event.payload];
    const stock=left.inputs[0].init.stock;
    assert.ok(a>0 && b>a);
    assert.deepEqual([result.visible.before,result.visible.after],[stock-a,stock-b]);
    assert.deepEqual([result.diff.before,result.diff.after],[a,b]);
    for (const i of [0,1,3,4]) assert.deepEqual(left.inputs[i],right.inputs[i]);
    assert.deepEqual(left.calls,right.calls);
    assert.equal(left.requests.length,2);
    assert.deepEqual(left.requests,right.requests);
    assert.equal(left.images[1][1][1].status,"Pending");
    assert.notDeepEqual(left.images[0],right.images[0]);
    if (result.sameWait) assert.deepEqual(left.images[1],right.images[1]);
    else assert.notDeepEqual(left.images[1],right.images[1]);
    assert.deepEqual(left.images[2],right.images[2]);
    assert.equal(left.images[2].length,7);
    assert.deepEqual(left.stages[2],right.stages[2]);
  }
  assert.deepEqual(found,[["lost",true],["stale",false],["half",false],["restore",true]]);
});

test("a single file reports an actual collision and suppresses stale evidence",async t=>{
  const {file,dir}=fixture(t,variants.lost);
  assert.deepEqual(readdirSync(dir),["only.gamma"]);
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","review"]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const r=JSON.parse(readFileSync(join(dir,"review","report.json"))),e=r.evidence;
  const d=e.currentInduction.digest;
  assert.equal(r.status,"analyzed");
  assert.equal(e.currentInduction.replyBalances.status,"open");
  assert.match(run.stdout,/SQLite · Only Locker.loan::Dispensed changed/);
  assert.match(run.stdout,/Before Return, v1.available.value was/);
  assert.match(run.stdout,/Return queued the same Locker.deposit.*before its reply.*tables matched/);
  assert.match(run.stdout,/same Locker.deposit::Received reply left both views at/);
  assert.ok(run.stdout.trim().split("\n").every(x=>x.length<=128));
  assert.equal(brief(r).split("\n").slice(0,-1).join("\n"),run.stdout.trim().split("\n").slice(0,-1).join("\n"));
  const [full]=balanceContrastLines(e.balanceContrast,d);
  assert.match(full,/stored rows alone cannot distinguish/);
  assert.deepEqual(balanceContrastLines(e.balanceContrast,"other"),[]);
  for (const edit of [
    x=>x.result.visible.before++,x=>x.right.images[1].pop(),x=>x.left.calls[1].payload.units++,
    x=>x.right.inputs[2].event.payload++,x=>x.right.stages[2].state.value++
  ]) {
    const bad=structuredClone(e.balanceContrast);
    edit(bad.rows[0]);
    assert.deepEqual(shortBalanceContrast(bad,d),[]);
    assert.deepEqual(balanceContrastLines(bad,d),[]);
  }
  // Recompute a checksum after corrupting both sides identically. The
  // evidence still has to agree with its other records.
  for (const damage of [
    s=>s.images[1].pop(),s=>s.images[1][1].pop(),s=>s.images[1][1][1].status="Settled",
    s=>s.stages[2].state.value++,s=>s.calls[0].payload.units++,s=>s.inputs[4].event.attemptId++,
    s=>s.requests.pop()
  ]) {
    const {evidence,...rest}=structuredClone(e.balanceContrast);
    const [row]=rest.rows;
    damage(row.left);
    damage(row.right);
    assert.deepEqual(shortBalanceContrast({...rest,evidence:hash(JSON.stringify(rest))},d),[]);
  }
  e.currentExecutions.program.digest="different";
  assert.equal(await balanceContrast(gamma,file,d,e),undefined);
});

// A new instrument reading legitimately replaces the previous one.
const meter=`module Meter
version 1
type Reading = Nat where self <= 8
event { Quick Calibrate Close }
external Probe {
  send quick(ref: Reading, timeout: Duration) -> Sampled(Reading) | TimedOut | UncertainCrash
  send slow(ref: Reading, timeout: Duration) -> Calibrated(Reading) | TimedOut | UncertainCrash
}
states v1 { Ready(Reading) Measuring Calibrating terminal Closed }
machine Meter(initial: Reading) uses Probe {
  init() => enter Ready(initial)
  state Ready(n) {
    on Quick => { send Probe.quick(initial, timeout: 10s) enter Measuring }
    on Calibrate => { send Probe.slow(initial, timeout: 10s) enter Calibrating }
    on Close => enter Closed
  }
  state Measuring {
    ignore Quick, Calibrate, Close
    on Probe.quick::Sampled(k) => enter Ready(k)
    on Probe.quick::{TimedOut | UncertainCrash} => enter Closed
  }
  state Calibrating {
    ignore Quick, Calibrate, Close
    on Probe.slow::Calibrated(k) => enter Ready(k)
    on Probe.slow::{TimedOut | UncertainCrash} => enter Closed
  }
}
view v1 -> Nat { Ready(n) => n Measuring | Calibrating | Closed => 0 }`;

test("replacement can be deliberate, but a changed second command or hidden reading defeats this witness",async t=>{
  const {row}=await compare(t,meter);
  assert.equal(row.result.sameWait,true);
  assert.notEqual(row.result.visible.before,row.result.visible.after);
  for (const source of [
    meter.replaceAll("(initial, timeout:","(n, timeout:"),meter.replace("Ready(n) => n","Ready(n) => 0")
  ]) {
    const {report}=await compare(t,source);
    assert.equal(report.status,"open");
    assert.ok(report.explored.stores>=2);
  }
});
