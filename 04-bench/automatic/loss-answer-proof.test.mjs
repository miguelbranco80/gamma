import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkedLossAnswers,lossAnswerProof} from "../../compiler/bin/model/loss-answer-proof.mjs";
import {lossAnswerLines,lossExclusions} from "../../compiler/bin/model/loss-answer-text.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {stripped} from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout=stripped("04-bench/exp2-payout/payout.gamma");
const pay="Bank.bank_payout", save="Vault.save";

async function inspect(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-loss-proof-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  if (source.includes("approval.gamma"))
    writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  writeFileSync(file,source);
  const {bindings,digest}=await compile(gamma,file);
  const report=await lossAnswerProof(gamma,file,{currentInduction:{digest}},dir);
  assert.equal(report?.status,"analyzed",report?.gaps.join(" / "));
  const rows=checkedLossAnswers(JSON.parse(JSON.stringify(report)),digest,dir);
  assert.equal(rows.length,report.rows.length);
  function excludes(operation,selector) {
    const matches=rows.filter(r=>r.operation===operation &&
      JSON.stringify(r.selector)===JSON.stringify(selector));
    assert.equal(matches.length,1,JSON.stringify(selector));
    return matches[0].excluded;
  }
  return {dir,file,digest,bindings,report,rows,excludes};
}

const display=(literal,path=[],view="v1")=>({view,path,literal});

test("payment loss excludes a terminal Rejected, even after more than one retry",async t=>{
  const {report,excludes,rows}=await inspect(t,payout);
  assert.equal(excludes(pay,display("Rejected")),true);
  assert.equal(excludes(pay,display("Cancelled")),true);
  assert.equal(excludes(pay,display("Paid")),false);
  assert.equal(excludes(pay,display("NeedsReconciliation")),false);
  assert.equal(excludes("Checks.run_budget",display("Rejected")),false);
  assert.deepEqual(rows.find(r=>r.operation===pay).losses,[pay+"::TimedOut",pay+"::UncertainCrash"]);
  assert.ok(report.stats.rounds>2);
  // A change only to what the customer reads must defeat the proof,
  // even if the internal Rejected tag itself is still impossible.
  for (const variant of [
    payout.replace("p.attempts + 1","1"),
    payout.replace("p.attempts >= 2","p.attempts > 5"),
    payout.replace('NeedsReconciliation => "NeedsReconciliation"','NeedsReconciliation => "Rejected"'),
  ]) {
    assert.notEqual(variant,payout);
    const x=await inspect(t,variant);
    assert.equal(x.excludes(pay,display("Rejected")),false);
    assert.equal(x.excludes(pay,display("Cancelled")),true);
  }
});

const basic=`module Archive
version 1
type Panel { state_code: String, blocked: Bool, count: Nat }
external Vault {
  send save(doc: String, timeout: Duration) -> Saved | Refused | TimedOut | UncertainCrash
}
event { GiveUp }
states v1 { Writing Waiting terminal Stored terminal Refused terminal Unknown(String) }
machine Archive() uses Vault {
  init() => { send Vault.save("A",timeout: 1s) enter Writing }
  state Writing {
    ignore GiveUp
    on Vault.save::Saved => enter Stored
    on Vault.save::Refused => enter Refused
    on Vault.save::{TimedOut | UncertainCrash} => enter Waiting
  }
  state Waiting after 1s => Stop {
    on GiveUp => enter Unknown("none")
    on Stop => enter Unknown("none")
  }
}
view v1 -> Panel {
  Writing | Waiting => Panel { state_code: "waiting", blocked: false, count: 0 }
  Stored => Panel { state_code: "saved", blocked: false, count: 1 }
  Refused => Panel { state_code: "none", blocked: true, count: 0 }
  Unknown => Panel { state_code: "check", blocked: false, count: 2 }
}
view v2 -> String {
  Writing | Waiting => "waiting"
  Stored => "saved"
  Refused | Unknown => "none"
}`;
const none=display("none",["stateCode"]);

test("wire paths, aliasing across views and unsupported expressions are separate questions",async t=>{
  const {excludes}=await inspect(t,basic);
  assert.equal(excludes(save,none),true);
  assert.equal(excludes(save,display(true,["blocked"])),true);
  assert.equal(excludes(save,display(0,["count"])),true);
  assert.equal(excludes(save,display("none",[],"v2")),false);
  // An unsupported copy cannot be treated as an absent literal.
  const dynamic=basic.replace('Unknown => Panel { state_code: "check"','Unknown(x) => Panel { state_code: x');
  const alias=await inspect(t,dynamic);
  assert.equal(alias.excludes(save,none),false);
  assert.equal(alias.excludes(save,display(true,["blocked"])),true);
  assert.ok(alias.rows.every(r=>r.selector.view));
  const raw=await inspect(t,basic.split("view v1")[0]);
  assert.equal(raw.excludes(save,{state:"Refused"}),true);
  assert.equal(raw.excludes(save,{state:"Unknown"}),false);
});

test("the loss itself, a timer and an unrelated caller can each supply the answer",async t=>{
  const grouped="on Vault.save::{TimedOut | UncertainCrash} => enter Waiting";
  for (const variant of [
    basic.replace(grouped,"on Vault.save::TimedOut => enter Refused\n    on Vault.save::UncertainCrash => enter Waiting"),
    basic.replace(grouped,"on Vault.save::TimedOut => enter Waiting\n    on Vault.save::UncertainCrash => enter Refused"),
    basic.replace('on Stop => enter Unknown("none")',"on Stop => enter Refused"),
    basic.replace('on GiveUp => enter Unknown("none")',"on GiveUp => enter Refused"),
  ]) {
    const {excludes}=await inspect(t,variant);
    assert.equal(excludes(save,none),false);
    assert.equal(excludes(save,display("saved",["stateCode"])),true);
  }
});

test("read proofs for the press exclude 'Unavailable' until the program books again",async t=>{
  const original=stripped("04-bench/auto-holdout/dispatch/dispatch.gamma");
  const retry=original.replace("on Press.book::{TimedOut | UncertainCrash} => { enter CheckWithPress(winner) }",
    `on Press.book::{TimedOut | UncertainCrash} => {
      send Press.book(order, winner, timeout: 3s, safe_until: cutoff(winner))
      enter Booking(winner)
    }`);
  assert.notEqual(original,retry);
  for (const source of [original,retry]) {
    const {excludes,file,digest}=await inspect(t,source);
    const selector=display("Unavailable");
    assert.equal(excludes("Press.book",selector),false);
    const reads=await readSafety(gamma,file,digest);
    async function check() {
      const report=await lossAnswerProof(gamma,file,{currentExecutions:{program:{digest}},readSafety:reads});
      return checkedLossAnswers(report,digest).find(r=>r.selector.literal==="Unavailable").excluded;
    }
    assert.equal(await check(),source===original);
    const evidence={currentExecutions:{program:{digest}},readSafety:reads};
    evidence.lossAnswers=await lossAnswerProof(gamma,file,evidence);
    assert.ok(lossExclusions(evidence,digest).length);
    assert.ok(lossAnswerLines(evidence,digest).length);
    reads.evidence="changed";
    assert.deepEqual(lossExclusions(evidence,digest),[]);
    assert.deepEqual(lossAnswerLines(evidence,digest),[]);
    assert.equal(await check(),false);
  }
});

test("a task copies its terminal payload, including a helper's conditional answer",async t=>{
  const print=stripped("04-bench/exp6-first-use/print/main.gamma"), create="Spool.create";
  const job=await inspect(t,print);
  assert.equal(job.excludes(create,display("Cancelled")),true);
  assert.equal(job.excludes(create,display("Conflict")),false);
  assert.equal(job.excludes(create,display("Queued")),false);
  const edited=await inspect(t,print.replace('else { "Conflict" }','else { "Cancelled" }'));
  assert.equal(edited.excludes(create,display("Cancelled")),false);
  // A task with a record result projects each scalar independently.
  const rooms=stripped("04-bench/exp6-first-use/rooms/main.gamma"), claim="Calendar.claim";
  const room=await inspect(t,rooms);
  assert.equal(room.excludes(claim,display("Unknown room",["status"])),true);
  assert.equal(room.excludes(claim,display("Unconfirmed",["status"])),false);
  const changed=await inspect(t,rooms.replace('status: "Conflict"','status: "Unknown room"'));
  assert.equal(changed.excludes(claim,display("Unknown room",["status"])),false);
});

test("an earlier deferred input can consume the new wait in the loss transaction",async t=>{
  const variant=basic.replace("ignore GiveUp","defer GiveUp")
    .replace('on GiveUp => enter Unknown("none")',"on GiveUp => enter Refused");
  const {bindings:{archiveMachine:m,archiveViews:v},excludes}=await inspect(t,variant);
  assert.equal(excludes(save,none),false);
  // A public store run independent of the search and the proof.
  let now=0;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"archive",nowMs:()=>now});
  try {
    store.createInstance(m,"A",{});
    const [claim]=store.claimPendingOutbox("A",now,m.protocol.command);
    assert.equal(claim.kind,save);
    assert.equal(store.dispatchEvent(m,"A",{kind:"GiveUp",eventId:"prior"}).deferred,true);
    now=1000;
    const {state}=store.dispatchEvent(m,"A",{kind:save+"::TimedOut",
      attemptId:claim.attemptId,claimGen:claim.claimGen});
    assert.equal(state.tag,"Refused");
    assert.deepEqual(v.v1(state),{stateCode:"none",blocked:true,count:0});
  } finally {store.close();}
});

test("the artifact, operation, selector, every solver answer and exact build belong together",async t=>{
  const {dir,file,digest,report}=await inspect(t,basic);
  const path=join(dir,report.proof.file), script=readFileSync(path,"utf8");
  assert.equal(hash(script),report.proof.digest);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),report.proof.expected);
  assert.deepEqual(checkedLossAnswers(report,"different"),[]);
  for (const edit of [
    x=>x.rows.pop(),x=>x.rows[0].losses.shift(),x=>x.rows[0].operation="Vault.other",
    x=>x.rows[0].selector.path[0]="other",x=>x.rows[0].selector.literal="fabricated",
    x=>x.rows[0].excluded=!x.rows[0].excluded,x=>x.proof.expected.pop(),
    x=>x.proof.digest=digest,x=>x.proof.file="../different",x=>x.status="open",
  ]) {
    const changed=structuredClone(report);
    edit(changed);
    assert.deepEqual(checkedLossAnswers(changed,digest),[]);
  }
  writeFileSync(path,script+"; different\n");
  assert.deepEqual(checkedLossAnswers(report,digest,dir),[]);
  writeFileSync(file,basic.replace("ignore GiveUp","defer GiveUp"));
  const stale=await lossAnswerProof(gamma,file,{currentInduction:{digest}});
  assert.equal(stale.status,"unverified");
  assert.deepEqual(checkedLossAnswers(stale,digest),[]);
});

test("the terminal state can hold several different public tags, including one chosen by a helper",async t=>{
  const album=stripped("04-bench/auto-holdout/pocket/pocket-copy.gamma");
  const save="Album.save", tag=name=>display(name,["tag"]);
  const {rows,excludes}=await inspect(t,album);
  assert.equal(rows.length,4);
  assert.ok(rows.every(r=>r.operation===save && !r.selector.state));
  assert.equal(excludes(save,tag("Ready")),false);
  assert.equal(excludes(save,tag("Failed")),false);
  assert.equal(excludes(save,tag("Cancelled")),true);
  assert.equal(excludes(save,tag("Unavailable")),true);
  const condition=album.replace("Ready(Copy { file: file, recipe: recipe })",
    'if file == "skip" { Unavailable } else { Ready(Copy { file: file, recipe: recipe }) }');
  assert.notEqual(condition,album);
  const test=await inspect(t,condition);
  assert.equal(test.excludes(save,tag("Unavailable")),false);
  const shortcut=album.replace("on Album.find::Rejected => enter Finished(Failed)",
    "on Album.find::Rejected => enter Finished(Cancelled)");
  const found=await inspect(t,shortcut);
  assert.equal(found.excludes(save,tag("Cancelled")),false);
  assert.equal(found.excludes(save,tag("Unavailable")),true);
});

test("losing a check fixes the drain destination, losing its cancellation can still end Cancelled",async t=>{
  for (const changed of [false,true]) {
    const body=changed?payout.replace('target: ToRejected("checks_timed_out")',"target: ToCancelled"):payout;
    const {bindings:{payoutFlowMachine:m},excludes}=await inspect(t,body);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"drain",nowMs:()=>0});
    try {
      for (const which of ["budget","compliance"]) {
        const check="Checks.run_"+which, cancel="Checks.cancel_"+which;
        assert.equal(excludes(check,display("Cancelled")),!changed);
        assert.equal(excludes(check,display("Rejected")),changed);
        assert.equal(excludes(cancel,display("Cancelled")),false);
        for (const loss of ["TimedOut","UncertainCrash"]) for (const early of [true,false]) {
          const id=which+loss+early;
          db.createInstance(m,id,{req:id,amount:100});
          const claim=()=>db.claimPendingOutbox(id,0,m.protocol.command);
          const send=e=>db.dispatchEvent(m,id,e);
          const reply=({kind,attemptId,claimGen},tag)=>send({kind:kind+"::"+tag,attemptId,claimGen,
            ...(tag==="UncertainCrash"&&{payload:{attemptId}})});
          const run=claim().find(c=>c.kind===check);
          if (early) assert.equal(send({kind:"Cancel"}).state.tag,"Draining");
          assert.equal(reply(run,loss).duplicate,early);
          const drains=claim();
          assert.equal(drains.length,2);
          assert.equal(reply(drains.find(c=>c.kind===cancel),loss).state.tag,"Draining");
          assert.equal(reply(drains.find(c=>c.kind!==cancel),"Drained").state.tag,"Draining");
          assert.equal(send({kind:"Cancel"}).state.tag,"Draining");
          const retry=claim();
          assert.deepEqual(retry.map(c=>c.kind),[cancel]);
          assert.equal(reply(retry[0],"Drained").state.tag,early||changed?"Cancelled":"Rejected");
        }
      }
    } finally {db.close();}
  }
});
