import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {receiptPaths} from "../../compiler/bin/model/receipt-paths.mjs";
import {checkedAmounts,terminalAmounts} from "../../compiler/bin/model/terminal-amounts.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const source=`module Cargo
version 1
type Crate { aisle: String, boxes: Nat }
type Receipt { units: Option<Nat> }
external Dock {
  send move(item: Crate, timeout: Duration) -> Moved(Crate) | TimedOut | UncertainCrash
  send readonly locate(ticket: Crate, timeout: Duration) -> Found(Crate) | TimedOut
}
states v1 { Moving(Crate) Checking(Crate) terminal Stored(Crate) terminal Pending }
machine Cargo() uses Dock {
  init(batch: Crate) => {
    send Dock.move(batch, timeout: 2s)
    enter Moving(batch)
  }
  state Moving(c) {
    on Dock.move::Moved(r) => {
      if r == c { enter Stored(r) } else { enter Pending }
    }
    on Dock.move::{TimedOut | UncertainCrash} => {
      send Dock.locate(c, timeout: 2s)
      enter Checking(c)
    }
  }
  state Checking(c) {
    on Dock.locate::Found(record) => {
      if record == c { enter Stored(record) } else { enter Pending }
    }
    on Dock.locate::TimedOut => enter Pending
  }
}
view v1 -> Receipt {
  Moving(c) => Receipt { units: None }
  Checking(c) => Receipt { units: None }
  Pending => Receipt { units: None }
  Stored(s) => Receipt { units: Some(s.boxes) }
}`;

async function inspect(t,text) {
  const {file,dir}=fixture(t,text);
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.status,"proved",f.error);
  const start={atMs:37,init:{batch:{aisle:"north",boxes:42}}};
  const seed={groups:new Map([["trial",[[start]]]]),gaps:new Set()};
  const e={currentInduction:f,currentExecutions:{status:"sampled",program:{digest:f.digest}}};
  for (const [k,loss] of [["receiptPaths","TimedOut"],["reopenedReceipts","UncertainCrash"]]) {
    const r=e[k]=await receiptPaths(gamma,file,f.digest,seed,undefined,dir,loss);
    assert.equal(r.status,"sampled",r.error??r.gaps.join(", "));
  }
  const report=e.terminalAmounts=await terminalAmounts(gamma,file,e,dir);
  if (!report) return {e,dir};
  assert.equal(report.status,"analyzed",report.error??report.gaps.join(", "));
  const archive=JSON.parse(JSON.stringify(e));
  const rows=checkedAmounts(archive,dir);
  assert.equal(rows.length,1);
  rerunProof(rows[0],dir,rows[0].proof.expected);
  const [row]=rows[0].rows;
  assert.deepEqual([row.sent,row.view],["sent.item.boxes","v1.units.#Some"]);
  assert.deepEqual(row.samples.map(x=>x.loss),["TimedOut","UncertainCrash"]);
  return {e:archive,dir,row,proof:rows[0].proof,file};
}

test("a matched receipt and two equal screens can still show seven fewer",async t=>{
  const edit=source.replace("Some(s.boxes)","Some(if s.boxes > 7 { s.boxes - 7 } else { 0 })");
  const {e,dir,row,proof,file}=await inspect(t,edit);
  for (const {sent,display} of row.samples) assert.deepEqual([sent,...display],[42,35,35]);
  for (const q of row.groups) assert.deepEqual(q.proved,{below:false,above:true,formula:{shift:"-7",floor:0}});
  const bytes=readFileSync(join(dir,proof.file),"utf8");
  const old="(- originField"+row.index+" 7)",wrong="(- originField"+row.index+" 8)";
  const changed=bytes.replaceAll(old,wrong);
  assert.notEqual(bytes,changed);
  const answer=execFileSync("z3",["-in","-smt2"],{input:changed,encoding:"utf8"}).trim().split(/\s+/);
  assert.equal(proof.expected.at(-1),"unsat");
  assert.equal(answer.at(-1),"sat");
  for (const damage of [
    x=>x.currentExecutions.program.digest="other",
    x=>x.currentExecutions.program.ignoredEnforcements=1,
    x=>x.receiptPaths.program.ignoredEnforcements=1,
    x=>x.receiptPaths.samples[0].direct.history.inputs[0].atMs++,
    x=>x.reopenedReceipts.samples[0].recovered.history.read.atMs++,
    x=>x.currentInduction.guards.checked--,
    x=>x.currentInduction.viewProjection.open++,
    x=>x.receiptPaths.samples[0].write.payload.item.boxes++,
    x=>x.reopenedReceipts.samples[0].recovered.history.reboots.pop(),
    x=>x.reopenedReceipts.samples[0].direct.ending.views.v1.units.value++,
    x=>x.terminalAmounts.checks[0].rows[0].groups[0].proved.formula.shift="0",
    x=>x.terminalAmounts.checks[0].proof.expected.pop()
  ]) {
    const bad=structuredClone(e);
    damage(bad);
    assert.deepEqual(checkedAmounts(bad,dir),[]);
  }
  for (const name of ["induction.smt2","source-guards.smt2","source-assignments.smt2","source-views.smt2",proof.file]) {
    const file=join(dir,name),bytes=readFileSync(file);
    writeFileSync(file,"(check-sat)");
    assert.deepEqual(checkedAmounts(e,dir),[]);
    writeFileSync(file,bytes);
  }
  assert.equal(checkedAmounts(e,dir).length,1);
  const corrupt=structuredClone(e);
  corrupt.receiptPaths.samples[0].direct.ending.views.v1.units.value++;
  const conflict=await terminalAmounts(gamma,file,corrupt);
  assert.equal(conflict.status,"disagreement");
  assert.match(conflict.error,/contradicts the earlier write proof/);
});

test("one matching point does not select the formula",async t=>{
  const edit=source.replace("Some(s.boxes)","Some(if s.boxes == 42 { 35 } else { s.boxes })");
  const {row}=await inspect(t,edit);
  for (const {sent,display} of row.samples) assert.deepEqual([sent,...display],[42,35,35]);
  for (const q of row.groups) assert.deepEqual(q.proved,{below:false,above:true});
});

test("a bypass, another attempt or a hidden view withhold the universal claim",async t=>{
  const {row}=await inspect(t,source);
  assert.deepEqual(row.groups[0].proved.formula,{shift:"0"});
  const bypass=source.replace("send Dock.move(batch,", "if batch.boxes == 17 { enter Stored(batch) } else { send Dock.move(batch,")
    .replace("enter Moving(batch)","enter Moving(batch) }");
  const retry=source.replace("TimedOut => enter Pending",
    "TimedOut => { send Dock.move(c, timeout: 2s) enter Moving(c) }");
  for (const variant of [bypass,retry]) {
    const {row}=await inspect(t,variant);
    for (const {sent,display} of row.samples) assert.deepEqual([sent,...display],[42,42,42]);
    assert.equal(row.groups[0].proved,undefined);
  }
  const hidden=await inspect(t,source.replace("Some(s.boxes)","None"));
  assert.equal(hidden.e.terminalAmounts,undefined);
});
