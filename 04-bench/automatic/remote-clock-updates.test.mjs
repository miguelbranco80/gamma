import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const read="Fleet.inspect::Open";
const original=readFileSync(new URL("../exp12-transfer/original.gamma",import.meta.url),"utf8");
const update=original.replace("stay Scanning(offer)",
  "stay Scanning(offer with { order: offer.order with { revision: 17 } })");

async function inspect(t,source) {
  const {dir,file}=fixture(t,source);
  const report=await remoteRules(gamma,file,undefined,dir);
  assert.equal(report?.status,"analyzed",report?.error);
  const find=x=>x.event===read;
  const row=report.rows.find(find);
  const checked=checkedRemoteRules(JSON.parse(JSON.stringify(report)),report.digest).find(find);
  if (row.status==="proved") assert.deepEqual(checked,JSON.parse(JSON.stringify(row)));
  else assert.equal(checked,undefined);
  return {dir,file,row};
}

// The second scan uses the current revision, even though it sees
// exactly the same clock as the first. Supply our own histories.
function run(m,n) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>1000});
  try {
    db.createInstance(m,"van",{job:"J",dock:"D",van:"V",target:4});
    const [call]=db.claimPendingOutbox("van",1000,m.protocol.command);
    for (let i=0;i<=n;i++) db.dispatchEvent(m,"van",{kind:"Scan",eventId:String(i),
      payload:{dock:i===n?"D":"other",van:"V"}});
    db.dispatchEvent(m,"van",{kind:read,attemptId:call.attemptId,claimGen:call.claimGen,
      payload:{ready:5,floor:1,spaces:4,revision:12}});
    const commands=db.claimPendingOutbox("van",1000,m.protocol.command);
    return commands.map(c=>[c.kind,c.payload.order,c.safeUntilMs]);
  } finally { db.close(); }
}

for (const entry of ["stay","enter"]) test(entry+" changes one field but preserves the clock and every branch",async t=>{
  const {dir,file,row}=await inspect(t,update.replace("stay Scanning(",entry+" Scanning("));
  assert.equal(row.status,"proved",row.reason);
  const [step]=row.fifoExclusions.clock.steps;
  assert.deepEqual(step.update,{stable:["saved.deadline","saved.order.bikes","saved.order.dock",
    "saved.order.job","saved.order.van"],varying:["saved.order.revision"]});
  assert.deepEqual(step.excluded,["Finished"]);
  assert.equal(row.commit.status,"proved",row.commit.reason);
  rerunProof(row,dir,["sat","sat","unsat","sat","sat","sat","unsat","sat","unsat","sat","unsat"]);
  for (const compact of [true,false]) {
    const text=remoteBranches(read,row,{compact,callers:[step.rule]}).join(" ");
    assert.match(text,/Scan to the latest saved values.*saved.order.revision/);
    assert.doesNotMatch(text,/with the saved values from this reply|saved is the reply/);
  }
  for (const edit of [
    x=>delete x.fifoExclusions.clock.steps[0].update,
    x=>x.fifoExclusions.clock.steps[0].update.stable.pop(),
    x=>x.proof.expected.splice(-2),
    x=>x.buffered.find(t=>t.state.tag==="Scanning").batch.order[1].next.value.order.revision++,
  ]) {
    const copy=structuredClone(row);
    edit(copy);
    assert.throws(()=>checkBuffered(copy));
  }
  const {machine}=await enforcedProgram(gamma,file);
  for (const n of [0,1,2,8,32]) {
    const order={job:"J",dock:"D",van:"V",bikes:4,revision:n?17:12};
    assert.deepEqual(run(machine,n),[["Fleet.hold",order,91000]]);
  }
});

test("stability of the deadline alone cannot justify stable branch choices",async t=>{
  const conditional=update.replace("scan.van == van","scan.van == van && offer.order.revision != 17");
  const {file,row}=await inspect(t,conditional);
  assert.equal(row.status,"open");
  assert.equal(row.fifoExclusions,undefined);
  const {machine}=await enforcedProgram(gamma,file);
  assert.equal(run(machine,0).length,1);
  assert.deepEqual(run(machine,1),[]);
});

test("unsafe arithmetic or a changed deadline leaves the stronger conclusion open",async t=>{
  for (const source of [
    update.replace("revision: 17","revision: offer.order.revision + 1"),
    original.replace("stay Scanning(offer)","stay Scanning(offer with { deadline: now })"),
  ]) {
    const {row}=await inspect(t,source);
    assert.equal(row.status,"open");
    assert.equal(row.fifoExclusions,undefined);
  }
});
