import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { decision } from "../../../compiler/bin/model/guided-replay.mjs";
import { program } from "../../../compiler/bin/model/upgrade-store.mjs";
import { committed } from "../../../compiler/bin/model/witness-store.mjs";
import { evaluate } from "../../../compiler/bin/model/witness-condition.mjs";
import { probe } from "./probe.mjs";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const timing=resolve(import.meta.dirname,"../timing");
const bench=resolve(import.meta.dirname,"../..");
const safe=readFileSync(join(timing,"safe.gamma"),"utf8");
const policy=join(timing,"board.policy");
const original=join(timing,"safe.gamma");

test("witness evidence on committed endpoints",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-witness-checks-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function save(name,source) {
    const file=join(dir,name+".gamma");
    writeFileSync(file,source);
    return file;
  }
  await t.test("all three outcomes of one race. A dishonest view at readback cannot reuse the predicted result",async()=>{
    const r=await probe(original,policy);
    assert.equal(r.verification,"bounded");
    assert.deepEqual(r.rows.map(w=>w.status),["replayed","replayed","replayed"]);
    for (const w of r.rows) {
      const [first,second]=w.inputs.slice(1).map(x=>x.event);
      const [a,b]=first.kind.includes("left")?[first.payload,second.payload]:[second.payload,first.payload];
      assert.deepEqual(w.observed.views.v1,{result:a===b?"Tie":a<b?"Lane 1":"Lane 2",margin:Math.abs(a-b)});
    }
    const tie=r.rows[0], p=await program(gamma,original,await program(gamma,original));
    let frame;
    const path=tie.inputs.map(input=>{
      const next=decision(p,frame,input);
      frame=next.frame;
      return {input,steps:next.steps};
    });
    const changed={...p,views:{v1:()=>({result:"Lane 2",margin:0})}};
    await assert.rejects(committed(changed,tie.term,path),/formula was false/);
    const source=save("biased",safe.replace("a < b","a <= b"));
    const bad=await probe(source,policy);
    assert.equal(bad.verification,"unverified");
    assert.deepEqual(bad.rows.map(w=>w.status),["refuted","replayed","replayed"]);
    assert.equal(bad.rows[0].proof,undefined);
  });

  await t.test("a shared label can be true through a different history. Check both operands",async()=>{
    const file=save("choices",`module Choice
version 1
fn never(x: Int) -> Bool { x < 5 && x > 7 }
event { End }
states v1 { Waiting terminal Impossible terminal Real }
machine Choice(n: Int) {
  init() => { if never(n) { enter Impossible } else { enter Waiting } }
  state Waiting { on End => enter Real }
}
view v1 -> String { Waiting => "pending" Impossible | Real => "done" }
contract {
  witness public: view(v1) == "done"
  witness history: (in Impossible || seen(End)) && view(v1) == "done"
  witness direct: in Impossible
}`);
    const [choice,history,direct]=(await probe(file)).rows;
    assert.equal(choice.status,"other-execution");
    assert.equal(choice.prefix.at(-1).state,"Impossible");
    assert.equal(choice.observed.state,"Real");
    assert.equal(history.status,"other-execution");
    assert.equal(history.proof.holds,true);
    assert.deepEqual(history.proof.atoms.map(a=>a.holds),[false,true,true]);
    assert.equal(direct.status,"refuted");
  });

  await t.test("one state can hold two variants. Matching the tag cannot establish the view",async()=>{
    const file=save("variants",`module Choice
version 1
fn rare(x: String) -> Bool { x + x == "opaque-pairopaque-pair" }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine Choice(x: String) { init() => enter Done(if rare(x) { Reject } else { Accept }) }
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { witness negative: view(v1) == "no" witness positive: view(v1) == "yes" }`);
    const [bad,good]=(await probe(file)).rows;
    assert.equal(bad.source,"not-excluded");
    assert.equal(bad.status,"unreplayed");
    assert.equal(bad.explored.matched,1);
    assert.equal(bad.proof,undefined);
    assert.equal(good.status,"replayed");
    assert.equal(good.observed.views.v1,"yes");
    // The sampler missed a genuine value. A manual control supplies it
    // only after the ordinary CLI has returned without evidence.
    const p=await program(gamma,file,await program(gamma,file));
    const input={ atMs:0,init:{x:"opaque-pair"} };
    const steps=decision(p,undefined,input).steps;
    const manual=await committed(p,bad.term,[{input,steps}]);
    assert.equal(manual.observed.views.v1,"no");
  });

  await t.test("admission guards still apply to witnesses about obligation absence",async()=>{
    const file=save("guards",safe+`
contract {
  enforce opposite on TimerDesk.read.left(sent, slot) => slot == 2
  witness requested: pending(TimerDesk.read.left)
  witness empty: !linear_live
}`);
    const [blocked,empty]=(await probe(file)).rows;
    assert.equal(blocked.status,"unreplayed");
    assert.ok(blocked.gaps.includes("ContractError"));
    assert.equal(empty.status,"unreplayed");
    assert.ok(empty.gaps.includes("ContractError"));
    assert.equal(empty.proof,undefined);
  });

  await t.test("reply filtering uses the answer actually delivered to the machine",async()=>{
    const file=save("flags",`module Desk
version 1
type Status { accepted: Bool }
external Api { send readonly query(timeout: Duration) -> Finished(Status) | TimedOut }
states v1 { Waiting terminal End }
machine Desk uses Api {
  init() => { send Api.query(timeout: 1s) enter Waiting }
  state Waiting {
    on Api.query::Finished(result) => enter End
    on Api.query::TimedOut => enter End
  }
}
contract {
  witness okay: seen(Api.query::Finished where accepted == true)
  witness denied: seen(Api.query::Finished where accepted == false)
}`);
    const rows=(await probe(file)).rows;
    assert.deepEqual(rows.map(w=>w.status),["replayed","replayed"]);
    assert.deepEqual(rows.map(w=>w.observed.trace.at(-1).input.event.payload.accepted),[true,false]);
  });

  await t.test("same timeout in both directions needs a real reclaimed read while its sibling remains live",()=>{
    const source=join(bench,"automatic/lanes/race");
    const [both,...races]=probe(source+".gamma",source+".policy").rows;
    assert.deepEqual(both.observed.pending,["Api.read.left","Api.read.right"]);
    assert.deepEqual(races.map(r=>r.observed.state),["Right","Left"]);
    for (const row of races) {
      const [retry]=row.reclaims;
      assert.equal(retry.atMs,1);
      assert.equal(row.status,"replayed");
      assert.deepEqual(row.calls.map(c=>c.claimGen),[1,1,2]);
      assert.deepEqual(row.calls.map(c=>c.atMs),[0,0,1]);
      assert.equal(row.calls.at(-1).attemptId,retry.attemptId);
      const [timeout,success]=row.inputs.slice(1);
      assert.equal(timeout.atMs,10000);
      assert.equal(success.atMs,10000);
      assert.equal(success.event.claimGen,2);
      assert.equal(success.event.attemptId,retry.attemptId);
      assert.ok(row.rows.every(q=>q.status==="Settled" && q.generation===(q.id===retry.attemptId ? 2 : 1)));
      assert.equal(row.observed.sent.length,2);
    }
  });

  await t.test("a Writer resumes the original task with the actual answer. The second caller still owns its wait",()=>{
    const run=name=>probe(join(bench,name+".gamma"),join(bench,name+".policy")).rows;
    const [direct,recovered]=run("exp4-payments/payout");
    assert.equal(recovered.inputs.at(-1).atMs,5000);
    const [yes,no]=run("exp5-publish/publish");
    for (const row of [direct,recovered,yes,no]) {
      assert.equal(row.status,"replayed");
      const [a,b]=row.local.queue;
      assert.notEqual(a.caller,b.caller);
      assert.equal(a.caller,row.local.instance);
      assert.equal(a.batch,b.batch);
      assert.equal(b.answer_json,null);
      assert.deepEqual(JSON.parse(a.answer_json),row.inputs.at(-1).event.payload);
      assert.deepEqual(row.local.history.at(-1).reply.value,row.inputs.at(-1).event.payload);
    }
    assert.deepEqual([yes,no].map(r=>r.proof.atoms[0].observed),[[true],[false]]);
    const [before,after]=run("exp5-publish/indexer");
    assert.deepEqual(before.local.queue.map(c=>!!c.answer_json),[false,false]);
    assert.deepEqual(after.local.queue.map(c=>!!c.answer_json),[true,false]);
    assert.equal(after.local.queue[1].batch,after.local.instance);
    assert.deepEqual(after.observed.pending,["Repository.apply"]);
    // A missing peer must never become an injected answer.
    const task=save("publish",readFileSync(join(bench,"exp5-publish/publish.gamma"),"utf8"));
    save("protocol",readFileSync(join(bench,"exp5-publish/protocol.gamma"),"utf8"));
    const [missing]=probe(task,join(bench,"exp5-publish/publish.policy")).rows;
    assert.equal(missing.status,"unsupported");
    assert.equal(missing.proof,undefined);
  });

  await t.test("verify and review display the committed observation without flags",()=>{
    const file=save("inline",safe+"\ncontract { witness draw: in Tie }");
    for (const command of ["review","verify"]) {
      const result=spawnSync(gamma,[command,file],{encoding:"utf8"});
      assert.equal(result.status,0,result.stderr);
      assert.match(result.stdout,/Reach_draw/);
      assert.match(result.stdout,/SQLite matched .*Tie/);
      assert.doesNotMatch(result.stdout,/execution is unproved|model only/);
    }
    const invoke=(...args)=>JSON.parse(spawnSync(gamma,["verify",file,"--json",...args],{encoding:"utf8"}).stdout);
    const [w]=invoke("--require","Reach_draw").witnesses;
    assert.equal(w.execution.status,"replayed");
    assert.equal(w.execution.digest,w.sourceCheck.digest);
    assert.ok(w.execution.proof.holds);
    assert.equal(invoke("--automatic").witnesses.length,0);
  });

  await t.test("five payout witnesses, including a real reopened database and four retry timers",async()=>{
    const file=join(bench,"exp2-payout","payout");
    const rows=(await probe(file+".gamma",file+".policy")).rows;
    assert.equal(rows.length,5);
    assert.ok(rows.every(w=>w.status==="replayed" && w.proof.holds));
    const recovered=rows.find(w=>w.name==="Reach_retry_after_crash");
    assert.equal(recovered.reboots.length,1);
    const [lost]=recovered.reboots;
    assert.equal(lost.kind,"Bank.bank_payout");
    assert.equal(recovered.rows.find(r=>r.id===lost.attemptId).status,"Settled");
    assert.ok(recovered.calls.some(c=>c.boot===2 && c.kind==="Bank.bank_lookup"));
    const fifth=rows.find(w=>w.name==="Reach_fifth_payment_request");
    assert.equal(fifth.rows.filter(r=>r.kind==="Bank.bank_payout").length,5);
    assert.equal(fifth.observed.trace.filter(s=>s.event==="RetryNow").length,4);
    assert.equal(fifth.proof.atoms[0].observed,5);
    const retired = fifth.inputs.filter(x=>x.event?.kind==="RetryNow");
    // Two previous states already allocated the first two timer IDs.
    assert.deepEqual(retired.map(x=>x.event.timerId),[3,4,5,6]);
    assert.deepEqual(retired,fifth.observed.trace.filter(s=>s.event==="RetryNow")
      .map(s=>({atMs:s.atMs,...s.input})));
  });
});

test("history counts actual handlers, excluding ignored arrivals and still deferred events",()=>{
  const term=["and",["since","Go","Reset"],["not",["seen","Skip"]]];
  const trace=[{event:"Go",deferred:true},{event:"Reset"},{event:"Skip",ignored:true}];
  assert.equal(evaluate(term,{trace}).holds,false);
  trace.push({event:"Go",phase:"Replay"});
  assert.equal(evaluate(term,{trace}).holds,true);
});
