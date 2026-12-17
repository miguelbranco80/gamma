import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {initialLines} from "../../compiler/bin/model/start-read.mjs";
import {checkedStart,startRules} from "../../compiler/bin/model/start-replay.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const file=name=>resolve(import.meta.dirname,"../"+name+".gamma");
const payments=file("exp4-payments/writer"), publishing=file("exp5-publish/indexer");
const digest=f=>inductionPlan(gamma,f).digest;
const run=(f,peer,out)=>startRules(gamma,f,digest(f),out,{direct:true,peer});
function changed(t,from,to) {
  const {dir,file:f}=fixture(t,readFileSync(payments,"utf8").replace(from,to));
  copyFileSync(file("exp4-payments/protocol"),join(dir,"protocol.gamma"));
  return {dir,f};
}

for (const [f,task,op,request,state] of [
  [payments,"exp4-payments/payout-v2","Ledger.record","Storage.write","Writing"],
  [publishing,"exp5-publish/publish","Catalog.publish","Repository.current","Reading"]
]) test(op+" assigns a real prefix, including both possible heads",async t=>{
  const {dir}=fixture(t,"");
  const r=JSON.parse(JSON.stringify(await run(f,undefined,dir)));
  assert.ok(checkedStart(r,digest(f)),r.error);
  assert.equal(r.claim.assignment.caller,digest(file(task)));
  assert.equal(r.claim.assignment.operation,op);
  assert.deepEqual(execFileSync("z3",[join(dir,r.proof.file)],{encoding:"utf8"}).trim().split("\n"),["sat","unsat"]);
  const [a,b,c]=r.examples.map(x=>x.assignment.assigned);
  assert.deepEqual(a,[b[0]]);
  assert.deepEqual(b,[c[1],c[0]]);
  assert.notEqual(b[0].owner,b[1].owner);
  assert.notDeepEqual(b[0].subject,b[1].subject);
  for (const x of r.examples) {
    const {assigned,trace}=x.assignment;
    const batch=JSON.stringify(["writer",op,1]);
    const head=assigned[0].subject, tail=assigned.length===2?{tag:"Some",value:assigned[1].subject}:{tag:"None"};
    for (const {owner} of assigned) {
      const start=trace.find(t=>t.instance===owner);
      assert.equal(start.event,"Init");
      assert.equal(start.args[r.claim.assignment.key],owner);
    }
    assert.deepEqual(x.input,{atMs:0,init:{batch,head,tail}});
    assert.deepEqual(x.state,{tag:state,value:{head,tail}});
    assert.deepEqual(x.requests,[{kind:request,attemptId:1,readonly:f===publishing,timeoutMs:5000,
      safeUntilMs:null,status:"Pending",claimGen:0,payload:f===payments?{batch,head,tail}:{edit:head}}]);
    assert.equal(trace.at(-1).instance,batch);
    assert.equal(trace.at(-1).event,"Init");
  }
  assert.match(initialLines({startRules:r},digest(f)).join("\n"),/Reopened one item and two items in both orders/);
  assert.match(initialLines({startRules:r},digest(f)).join("\n"),/saves the optional second item in next\.tail/);
  for (const alter of [
    s=>s.examples.pop(),
    s=>s.examples[2].assignment.assigned.reverse(),
    s=>s.claim.assignment.caller="another",
    s=>s.examples[1].requests[0].payload={}
  ]) {
    const copy=structuredClone(r);
    alter(copy);
    assert.equal(checkedStart(copy,digest(f)),undefined);
    assert.deepEqual(initialLines({startRules:copy},digest(f)),[]);
  }
});

test("a matching peer is required and a veto of only the pair blocks the rule",async t=>{
  const {f}=changed(t,"Storage.write(batch, head, tail,","Storage.write(batch, head, None,");
  const missing=await run(f);
  assert.equal(missing.status,"open");
  assert.match(missing.error,/No matching local peer/);
  const wrong=await run(f,file("exp5-publish/publish"));
  assert.equal(wrong.status,"open");
  assert.match(wrong.error,/same local interface/);
  const pair=await run(f,file("exp4-payments/payout"));
  assert.equal(pair.status,"open");
  // The real second flush fails before there can be a second proposed start.
  assert.deepEqual([pair.explored.assignments,pair.explored.decisions],[2,1]);
  assert.match(pair.error,/queued_batch/);
  assert.equal(pair.proof,undefined);
});

test("a Writer can send both items and still forget the second in its state",async t=>{
  const {f}=changed(t,"enter Writing { head: head, tail: tail }","enter Writing { head: head, tail: None }");
  const r=await run(f,file("exp4-payments/payout"));
  assert.equal(r.status,"proved",r.error);
  const pair=r.examples[1];
  assert.equal(pair.requests[0].payload.tail.tag,"Some");
  assert.deepEqual(pair.state.value.tail,{tag:"None"});
  const lines=initialLines({startRules:r},r.digest).join("\n");
  assert.match(lines,/One and two items gave the same Writer state in SQLite/);
  assert.match(lines,/next.tail = None/);
  assert.match(lines,/sent.tail = start.tail/);
});

test("a cold read detects owner, caller, state and command drift after the live checks",async t=>{
  const proto=SqliteGammaStore.prototype, close=proto.close;
  t.after(()=>{ proto.close=close; });
  for (const [sql,reason] of [
    ["UPDATE machine_owners SET machine_name='other' WHERE machine_name='Writer'",/owner/],
    ["UPDATE local_calls SET subject_json='{}' WHERE seq=2",/subject/],
    ["UPDATE envelopes SET state_json='{}' WHERE id IN (SELECT batch FROM local_calls)",/state/],
    ["UPDATE outbox SET payload_json='{}' WHERE instance_id IN (SELECT batch FROM local_calls)",/request/],
    ["UPDATE outbox SET boot_id='other' WHERE instance_id IN (SELECT batch FROM local_calls)",/claim/]
  ]) {
    let edits=0;
    proto.close=function() {
      const {file}=this.db.prepare("PRAGMA database_list").get();
      if (file.endsWith("/work.db") && this.db.prepare("SELECT COUNT(*) AS n FROM local_calls").get().n===2)
        edits+=this.db.prepare(sql).run().changes;
      close.call(this);
    };
    const r=await run(payments);
    assert.ok(edits,sql);
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,reason);
    assert.equal(r.proof,undefined);
  }
});
