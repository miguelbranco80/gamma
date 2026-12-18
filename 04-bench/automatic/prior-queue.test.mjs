import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedPriorRequests,priorRequestLines,priorRequests} from "../../compiler/bin/model/prior-requests.mjs";
import {stripped} from "./bare.mjs";

const root=resolve(import.meta.dirname,"../.."), gamma=join(root,"compiler/bin/gamma");
const payments=["exp4-payments","writer","payout-v2"];
const publish=["exp5-publish","indexer","publish"];
async function compare(t,[folder,actor,caller],edit=x=>x,intact=false) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-prior-assignment-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=name=>"04-bench/"+folder+"/"+name+".gamma";
  const path=name=>join(dir,name+".gamma");
  for (const name of ["protocol",caller,actor]) {
    const s=intact?readFileSync(join(root,file(name)),"utf8"):stripped(file(name));
    writeFileSync(path(name),name===actor?edit(s):s);
  }
  const report=await priorRequests(gamma,[join(root,file(actor)),path(actor)],{out:dir,peer:path(caller)});
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedPriorRequests(JSON.parse(JSON.stringify(report)),report.digests);
  assert.equal(rows.length,folder==="exp4-payments"?2:3);
  assert.ok(report.caller && report.writer);
  for (const row of rows) {
    if (!row.proof) continue;
    const script=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(script)),row.proof.digest);
    const answers=execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,row.proof.expected);
  }
  return {rows,report};
}

test("all six old request checks survive removing every caller and Writer contract",async t=>{
  for (const intact of [true,false]) for (const fixture of [payments,publish]) {
    const {rows,report}=await compare(t,fixture,undefined,intact);
    assert.equal(rows.flatMap(r=>r.rules).length,fixture===payments?2:4);
    assert.deepEqual(rows.map(r=>r.assignment.sends),fixture===payments?[1,6]:[5,1,4]);
    for (const row of rows) {
      assert.equal(row.status,"proved");
      assert.deepEqual(row.proof.expected,["sat","unsat","sat","sat","unsat"]);
      assert.equal(row.assignment.advances,2);
      assert.equal(row.example.prior.accepted,true);
      if (row.operation!=="Storage.write") assert.equal(row.example.advanced,true);
    }
    const stale=structuredClone(report);
    stale.rows[0].example.queue.operation="other";
    assert.deepEqual(checkedPriorRequests(stale,report.digests),[]);
  }
});

test("using the previous caller's item after a reply reaches the queue and fails the earlier guard",async t=>{
  for (const [fixture,before,after,operation,key,rule] of [
    [payments,"watch(batch, next","watch(batch, s.head","Storage.watch","item","queued_item"],
    [publish,"current(next","current(s.head","Repository.current","edit","read_queued"],
  ]) {
    const {rows,report}=await compare(t,fixture,s=>s.replace(before,after));
    const row=rows.find(r=>r.operation===operation);
    assert.equal(row.status,"refused");
    assert.equal(row.proof.expected[4],"sat");
    assert.equal(row.example.advanced,true);
    assert.equal(row.example.prior.rule.name,rule);
    assert.notDeepEqual(row.example.request[key],row.example.queue.head);
    assert.deepEqual(row.example.queue.tail,{tag:"None"});
    const lines=priorRequestLines({previousInduction:{digest:report.digests[0]},currentInduction:{digest:report.digests[1]},
      priorRequests:report},JSON.stringify,true);
    assert.ok(lines[0].includes(operation+"."+key+" still held caller 1’s record") && lines[0].includes(rule));
    assert.ok(lines[0].length<=126);
  }
});

test("dropping the second entry or reversing the decision changes the recorded request",async t=>{
  const a=await compare(t,payments,s=>s.replace("write(batch, head, tail","write(batch, head, None"));
  const b=await compare(t,publish,s=>s.replace("s.head.base == revision","s.head.base != revision"));
  const [write]=a.rows, apply=b.rows[1];
  assert.equal(write.status,"refused");
  assert.equal(write.example.prior.rule.name,"queued_batch");
  assert.equal(write.example.queue.tail.tag,"Some");
  assert.equal(write.example.request.tail.tag,"None");
  assert.equal(apply.status,"refused");
  assert.equal(apply.example.prior.rule.name,"compare_base");
  const {edit,observed,accept}=apply.example.request;
  assert.notEqual(accept,edit.base===observed);
});

test("all passing examples and an unsatisfiable last question cannot repair a broken assignment proof",async t=>{
  const {rows}=await compare(t,publish,s=>s.replace("stay Reading(s)",
    'stay Reading { head: s.head with { blob: "lost" }, tail: s.tail }'));
  for (const row of rows) {
    assert.equal(row.status,"open");
    assert.equal(row.example.prior.accepted,true);
    assert.deepEqual(row.proof.expected,["sat","sat","sat","sat","unsat"]);
  }
});

test("a current rule blocking the divergent request cannot prove the earlier one",async t=>{
  const {rows}=await compare(t,payments,s=>s.replace("watch(batch, next","watch(batch, s.head"),true);
  const watch=rows.find(r=>r.operation==="Storage.watch");
  assert.equal(watch.status,"open");
  assert.equal(watch.proof.expected.at(-1),"sat");
  assert.equal(watch.example?.prior.accepted,true);
});
