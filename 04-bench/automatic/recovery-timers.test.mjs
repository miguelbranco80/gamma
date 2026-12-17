// Without a held sibling and a future reading, ordinary generation
// cannot file this sample. Supply only the source to each CLI.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { load } from "../../compiler/bin/model/recovery.mjs";
import { bounds, crash } from "../../compiler/bin/model/recovery-search.mjs";
import { extraCrashes } from "../../compiler/bin/model/reply-crashes.mjs";
import { fixture, gamma } from "./recovery-fixture.mjs";
import { invoke } from "./bare.mjs";

const lab = `module Specimen
version 1
type Reading { serial: String, valid: Instant }
type Label { lot: String, serial: String }
external Lab {
  send readonly test(channel: String, timeout: Duration)
    -> Result(Reading) | TimedOut lanes(first, second)
  send file(lot: String, reading: Reading, timeout: Duration, safe_until: Instant)
    -> Filed(Label) | Expired | TimedOut | UncertainCrash
}
event { Stop }
states v1 {
  Sampling(Option<Reading>)
  Filing(Reading)
  terminal Verified
  terminal Audit
  terminal Stopped
}
machine Test(lot: String) uses Lab {
  init() => {
    send Lab.test.first("A", timeout: 2s)
    send Lab.test.second("B", timeout: 2s)
    enter Sampling(None)
  }
  state Sampling(data) after 1s => Finish {
    on Stop => { enter Stopped }
    on Lab.test.first::Result(r) => { stay Sampling(Some(r)) }
    on Lab.test.second::Result(r) => { stay Sampling(None) }
    on Lab.test.first::TimedOut => { stay Sampling(data) }
    on Lab.test.second::TimedOut => { stay Sampling(data) }
    on Finish => {
      match data {
        None => { enter Stopped }
        Some(r) => {
          if now < r.valid && r.serial != "" && r.serial != lot && lot != "" {
            send Lab.file(lot, r, timeout: 1s, safe_until: r.valid)
            enter Filing(r)
          } else { enter Stopped }
        }
      }
    }
  }
  state Filing(x) {
    ignore Stop
    on Lab.file::Filed(label) => {
      if label.lot == lot && label.serial == x.serial { enter Verified }
      else { enter Audit }
    }
    on Lab.file::{TimedOut | UncertainCrash | Expired} => { enter Audit }
  }
}
`;

function results(r) {
  const [sample] = r.discovery.replyPaths.timed;
  assert.equal(sample.operation,"Lab.file");
  assert.equal(sample.atMs,1000);
  assert.deepEqual(sample.results.map(x=>x.changed ?? x.caller),[undefined,"lot","Stop"]);
  return sample.results.map(x=>r.cases[x.caseIndex]);
}

test("a timer hands off the file while the other lab read waits", t=>{
  const {dir} = fixture(t,lab);
  const cli = invoke(dir,gamma,["review","app.gamma","--recover","--out","review"]);
  assert.equal(cli.status,0,cli.stdout);
  assert.match(cli.stdout,/Changed lot only .*→ Audit/);
  assert.match(cli.stdout,/Stop before reply .*→ Verified/);
  const {evidence:e} = JSON.parse(readFileSync(join(dir,"review/report.json")));
  const r = e.recovery;
  assert.equal(r.status,"sampled");
  assert.equal(r.crashes,r.discovery.sites+5);
  assert.ok(r.crashes<=bounds.crashes);
  assert.equal(e.currentAnswers.recovery.status,"sampled");
  const [before,after] = r.cases.slice(r.discovery.sites);
  assert.deepEqual([before.cut,after.cut],["before-write","after-write"]);
  assert.deepEqual(before.interrupted,after.interrupted);
  assert.equal(before.machineDigest,after.machineDigest);
  const cmd = after.interrupted, {lot,reading} = cmd.payload;
  assert.equal(cmd.kind,"Lab.file");
  assert.equal(cmd.safeUntilMs,reading.valid);
  assert.ok(reading.valid>1000 && reading.serial && lot && reading.serial!==lot);
  assert.deepEqual(before.saved.writes,[]);
  assert.deepEqual(after.saved.writes,[{kind:cmd.kind,payload:cmd.payload,ordinary:1,idempotent:1}]);
  for (const c of [before,after]) {
    assert.deepEqual(c.prefix.map(x=>x.event??x.send),
      ["Init","Lab.test.first","Lab.test.second","Lab.test.first::Result","Finish",...(c===after?[cmd.kind]:[])]);
    assert.equal(c.prefix[2].reply,undefined);
    assert.deepEqual(c.prefix[3].answer,reading);
    assert.deepEqual(c.saved.work.map(w=>w.kind),[cmd.kind]);
    assert.equal(c.recovery.outcomes[0].trace[0].event,"Lab.file::UncertainCrash");
    assert.equal(c.recovery.outcomes[0].state.tag,"Audit");
  }
  const rows = results(r);
  assert.deepEqual(rows.map(c=>c.saved.state.tag),["Verified","Audit","Verified"]);
  for (const [i,c] of rows.entries()) {
    assert.equal(c.cut,"pump-committed");
    const send = c.prefix.find(x=>x.send===cmd.kind);
    assert.deepEqual(send.payload,cmd.payload);
    assert.equal(send.reply.value.serial,reading.serial);
    assert.equal(send.reply.value.lot===lot,i!==1);
    assert.deepEqual(c.recovery.checks.map(x=>x.event.kind),["Finish",...(i===2?["Stop"]:[]),"Lab.file::Filed"]);
    assert.equal(c.recovery.outcomes[0].state.tag,c.saved.state.tag);
  }
});

test("a looser application guard and cancellation produce distinct saved evidence", t=>{
  const loose = results(fixture(t,lab.replace("label.lot == lot && ","")).run());
  assert.deepEqual(loose.map(c=>c.saved.state.tag),["Verified","Verified","Verified"]);
  const rows = results(fixture(t,lab.replace("ignore Stop","on Stop => { enter Stopped }")).run());
  assert.deepEqual(rows.map(c=>c.saved.state.tag),["Verified","Audit","Stopped"]);
  const c = rows[2];
  assert.equal(c.saved.writes[0].ordinary,1);
  assert.equal(c.saved.settled.some(s=>s.kind==="Lab.file"),false);
  assert.deepEqual(c.recovery.checks.map(x=>x.event.kind),["Finish","Stop","Lab.file::Filed"]);
});

test("spare slots only, a fresh live timer, exact checkpoints, no early second answer",async t=>{
  const f = fixture(t,lab);
  const file = join(f.dir,"app.gamma"), p = await load(gamma,file);
  const cases = ["Lab.test.first","Lab.test.second"].map(kind=>({cut:"read-in-flight",kind}));
  const gaps = new Set();
  const audit = await extraCrashes(gamma,file,p,cases,{...bounds,crashes:3},gaps);
  assert.equal(cases.length,3);
  assert.equal(audit.added.length,1);
  assert.ok(gaps.has("Additional crash points beyond the limit"));
  const attempt = (c,dir=mkdtempSync(join(f.dir,"kill-")))=>crash(gamma,file,p,dir,c);
  const target = cases[2];
  assert.equal(target.cut,"before-write");
  const dir = mkdtempSync(join(f.dir,"worker-"));
  attempt(target,dir);
  // Read the dead worker's WAL before the recovery harness opens it.
  const db = new DatabaseSync(join(dir,"gamma.sqlite"),{readOnly:true});
  try {
    assert.deepEqual(db.prepare("SELECT status, claim_gen FROM outbox ORDER BY attempt_id").all().map(Object.values),
      [["Settled",1],["Cancelled",1],["Dispatched",1]]);
    assert.equal(db.prepare("SELECT status FROM timers").get().status,"Fired");
  } finally { db.close(); }
  const changed = structuredClone(target);
  changed.path[0].prefix.timer.timerId++;
  assert.throws(()=>attempt(changed),/Different reads or timer/);
  assert.throws(()=>attempt({...target,checkpoint:"stale"}),/changed the saved rows/);
  f.mutate("compiler/bin/model/recovery.mjs",
    "return (round.hold.pending ??= Promise.withResolvers()).promise;",'return {tag:"TimedOut"};');
  f.run(/Expected one read settlement/);
});

test("the reserved sibling cannot be held through its own timeout", t=>{
  const r = fixture(t,lab.replaceAll("timeout: 2s","timeout: 1s")).run();
  assert.equal(r.discovery.replyPaths?.timed,undefined);
  assert.ok(r.gaps.includes("No interrupted send for Lab.file"));
});

// The first test counts only after the second one unlocks it. Returning
// in issue order, or holding either result until Finish, cannot file.
const paired = lab
  .replace("type Label","type Batch { armed: Bool, reading: Option<Reading> }\ntype Label")
  .replace("Sampling(Option<Reading>)","Sampling(Batch)")
  .replace("enter Sampling(None)","enter Sampling(Batch { armed: false, reading: None })")
  .replace("stay Sampling(Some(r))","if data.armed { stay Sampling(data with { reading: Some(r) }) } else { stay Sampling(data) }")
  .replace("stay Sampling(None)","stay Sampling(data with { armed: true })")
  .replace("match data {","match data.reading {");

test("a reply example alone reaches the timed write and a second record on reboot", t=>{
  const retry = paired.replace("on Lab.file::{TimedOut | UncertainCrash | Expired} => { enter Audit }",
    `on Lab.file::{TimedOut | Expired} => { enter Audit }
    on Lab.file::UncertainCrash => {
      send Lab.file(lot, x, timeout: 1s, safe_until: x.valid)
      enter Filing(x)
    }`);
  const f = fixture(t,retry);
  const head = "export async function issueCutoffs(compiler,file,digest,out) {";
  f.mutate("compiler/bin/model/issue-cutoff.mjs",head,head+' return {status:"no-replay"};');
  const r = f.run();
  assert.match(r.discovery.replyPaths.timed[0].id,/^timer-reply-/);
  const [before,after] = r.cases.filter(c=>c.kind==="Lab.file");
  assert.equal(before.machineDigest,after.machineDigest);
  assert.deepEqual(after.prefix.map(t=>t.event??t.send),["Init","Lab.test.first","Lab.test.second",
    "Lab.test.second::Result","Lab.test.first::Result","Finish","Lab.file"]);
  assert.deepEqual(after.saved.settled.map(s=>s.attemptId),[2,1]);
  assert.deepEqual(after.interrupted.payload.reading,after.prefix[4].answer);
  const repeated = r.programRepeats.find(x=>x.operation==="Lab.file");
  assert.equal(r.cases[repeated.caseIndex],after);
  const out = after.recovery.outcomes[repeated.outcomeIndex];
  assert.equal(out.trace[0].event,"Lab.file::UncertainCrash");
  assert.notEqual(out.trace[repeated.stepIndex].attemptId,after.interrupted.attemptId);
  assert.deepEqual(out.writes,[{kind:"Lab.file",payload:after.interrupted.payload,ordinary:2,idempotent:1}]);
  const claim = "const {atMs,attemptId,safeUntilMs} = call;";
  f.mutate("compiler/bin/model/recovery-timers.mjs",claim,claim+" call.payload = {};");
  f.run(/Timed handoff disagreed/);
});

test("each read costs a step and both must actually settle before the timed handoff",async t=>{
  const f = fixture(t,paired);
  const file = join(f.dir,"app.gamma"), p = await load(gamma,file);
  async function extra(depth) {
    const cases = ["Lab.test.first","Lab.test.second"].map(kind=>({cut:"read-in-flight",kind}));
    await extraCrashes(gamma,file,p,cases,{...bounds,depth},new Set());
    return cases.slice(2);
  }
  assert.deepEqual(await extra(2),[]);
  const [target] = await extra(3);
  const attempt = c=>crash(gamma,file,p,mkdtempSync(join(f.dir,"kill-")),c);
  assert.equal(target.cut,"before-write");
  const dir = mkdtempSync(join(f.dir,"worker-"));
  crash(gamma,file,p,dir,target);
  const db = new DatabaseSync(join(dir,"gamma.sqlite"),{readOnly:true});
  try {
    assert.deepEqual(db.prepare("SELECT kind,status FROM outbox ORDER BY attempt_id").all().map(Object.values),
      [["Lab.test.first","Settled"],["Lab.test.second","Settled"],["Lab.file","Dispatched"]]);
    assert.equal(db.prepare("SELECT status FROM timers").get().status,"Fired");
  } finally { db.close(); }
  const wrong = structuredClone(target);
  wrong.path[0].prefix.reads[1].attemptId = 2;
  assert.throws(()=>attempt(wrong),/Different reads or timer/);
  const reversed = structuredClone(target);
  reversed.path[0].prefix.reads.reverse();
  assert.throws(()=>attempt(reversed),/Different crash point|Crash point not reached/);
});
