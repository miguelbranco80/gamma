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

// The second read exists only after the first has settled. Only the second
// answer arms Finish. The ordinary generated readings miss the future date.
const serial = `module ColdChain
version 1
type Seal { code: String, valid: Instant }
type File { lot: String, code: String }
external Depot {
  send readonly locate(lot: String, timeout: Duration) -> Bin(String) | TimedOut
  send readonly inspect(bin: String, timeout: Duration) -> Found(Seal) | TimedOut
  send archive(lot: String, seal: Seal, timeout: Duration, safe_until: Instant)
    -> Stored(File) | Expired | TimedOut | UncertainCrash
}
event { Stop }
states v1 {
  Locating
  Inspecting
  Holding(Seal)
  Writing(Seal)
  terminal Verified
  terminal Audit
  terminal Stopped
}
machine ColdChain(lot: String) uses Depot {
  init() => {
    send Depot.locate(lot, timeout: 2s)
    enter Locating
  }
  state Locating {
    on Stop => enter Stopped
    on Depot.locate::Bin(b) => {
      if b != "" && b != lot {
        send Depot.inspect(b, timeout: 2s)
        enter Inspecting
      } else { enter Stopped }
    }
    on Depot.locate::TimedOut => enter Stopped
  }
  state Inspecting {
    on Stop => enter Stopped
    on Depot.inspect::Found(s) => enter Holding(s)
    on Depot.inspect::TimedOut => enter Stopped
  }
  state Holding(s) after 1s => Finish {
    on Stop => enter Stopped
    on Finish => {
      if s.valid > now && s.code != "" && s.code != lot && lot != "" {
        send Depot.archive(lot, s, timeout: 1s, safe_until: s.valid)
        enter Writing(s)
      } else { enter Stopped }
    }
  }
  state Writing(s) {
    ignore Stop
    on Depot.archive::Stored(f) => {
      if f.lot == lot && f.code == s.code { enter Verified }
      else { enter Audit }
    }
    on Depot.archive::{TimedOut | Expired} => enter Audit
    on Depot.archive::UncertainCrash => enter Audit
  }
}
`;

test("two serial replies expose a missing timed write without displacing ordinary cases", t=>{
  const f = fixture(t,serial), r = f.run();
  const [timed] = r.discovery.replyPaths.timed;
  assert.equal(timed.serialReads,2);
  assert.equal(timed.operation,"Depot.archive");
  assert.equal(timed.atMs,1000);
  const [before,after,plain,edited,caller] = r.cases.slice(r.discovery.sites);
  assert.deepEqual([before.cut,after.cut],["before-write","after-write"]);
  assert.equal(before.machineDigest,after.machineDigest);
  assert.deepEqual(after.interrupted,before.interrupted);
  const {lot,seal} = after.interrupted.payload;
  assert.equal(after.interrupted.safeUntilMs,seal.valid);
  assert.ok(lot && seal.code && seal.code!==lot && seal.valid>1000);
  assert.deepEqual(after.prefix.map(x=>x.event??x.send),["Init","Depot.locate","Depot.locate::Bin",
    "Depot.inspect","Depot.inspect::Found","Finish","Depot.archive"]);
  assert.deepEqual(after.prefix.map(x=>x.atMs),[0,0,0,0,0,1000,1000]);
  const bin = after.prefix[2].answer;
  assert.ok(bin && bin!==lot);
  assert.deepEqual(after.prefix[3].payload,{bin});
  assert.deepEqual(after.prefix[4].answer,seal);
  assert.deepEqual(after.saved.settled.map(s=>[s.kind,s.attemptId,s.claimGen]),[["Depot.locate",1,1],["Depot.inspect",2,1]]);
  assert.deepEqual(before.saved.writes,[]);
  assert.deepEqual(after.saved.writes,[{kind:"Depot.archive",payload:{lot,seal},ordinary:1,idempotent:1}]);
  for (const row of [before,after]) {
    const [out] = row.recovery.outcomes;
    assert.equal(out.trace[0].event,"Depot.archive::UncertainCrash");
    assert.equal(out.state.tag,"Audit");
    assert.deepEqual(out.writes,row.saved.writes);
  }
  assert.deepEqual(timed.results.map(x=>x.changed??x.caller),[undefined,"lot","Stop"]);
  assert.deepEqual([plain,edited,caller].map(x=>x.saved.state.tag),["Verified","Audit","Verified"]);
  assert.deepEqual(caller.recovery.checks.map(x=>x.event.kind),["Finish","Stop","Depot.archive::Stored"]);
  assert.ok(r.gaps.includes("No recorded transition for Depot.archive::Expired"));

  // Remove only the serial prefix. Existing simultaneous reads and the
  // ordinary discovery queue still run with the same crash and step caps.
  f.mutate("compiler/bin/model/recovery-timers.mjs","const target = await prepare(run,path,action);","const target = action;");
  const prior = f.run();
  assert.ok(prior.gaps.includes("No interrupted send for Depot.archive"));
  assert.equal(prior.discovery.replyPaths.matched,0);
  assert.equal(r.discovery.prefixes,prior.discovery.prefixes);
  assert.equal(r.crashes,prior.crashes+5);
  assert.equal(r.redeliveries,prior.redeliveries+9);
  assert.deepEqual(r.cases.slice(0,prior.crashes),prior.cases);
});

test("reissuing on the lost archive reply produces a second ordinary record", t=>{
  const f = fixture(t,serial.replace("on Depot.archive::UncertainCrash => enter Audit",
    "on Depot.archive::UncertainCrash => { send Depot.archive(lot, s, timeout: 1s, safe_until: s.valid) enter Writing(s) }"));
  const head = "export async function issueCutoffs(compiler,file,digest,out) {";
  f.mutate("compiler/bin/model/issue-cutoff.mjs",head,head+' return {status:"no-replay"};');
  const r = f.run(), [hit] = r.programRepeats;
  assert.match(r.discovery.replyPaths.timed[0].id,/^timer-reply-/);
  assert.equal(hit.operation,"Depot.archive");
  const row = r.cases[hit.caseIndex], out = row.recovery.outcomes[hit.outcomeIndex];
  assert.equal(row.cut,"after-write");
  assert.equal(out.trace[0].event,"Depot.archive::UncertainCrash");
  assert.equal(out.trace[hit.stepIndex].attemptId,4);
  assert.deepEqual(out.writes,[{kind:hit.operation,payload:row.interrupted.payload,ordinary:2,idempotent:1}]);
});

async function serialProbe(t,source) {
  const {dir} = fixture(t,source), file = join(dir,"app.gamma"), p = await load(gamma,file);
  async function extra(depth,spare=bounds.crashes) {
    const cases = Object.keys(p.layout.operations).filter(k=>p.layout.operations[k].mode==="read")
      .map(kind=>({cut:"read-in-flight",kind}));
    const n = cases.length;
    await extraCrashes(gamma,file,p,cases,{...bounds,depth,crashes:Math.min(bounds.crashes,n+spare)},new Set());
    return cases.slice(n);
  }
  return {dir,extra,kill:(c,path=mkdtempSync(join(dir,"worker-")))=>crash(gamma,file,p,path,c)};
}

test("the fresh worker must reproduce both settlements and use the newly armed timer",async t=>{
  const moved = serial.replace("state Locating {","state Locating after 4s => SearchExpired { on SearchExpired => enter Stopped");
  const {dir,extra,kill} = await serialProbe(t,moved);
  assert.deepEqual(await extra(2),[]);
  assert.deepEqual((await extra(3,1)).map(c=>c.cut),["before-write"]);
  const cases = await extra(3);
  assert.deepEqual(cases.map(c=>c.cut),["before-write","after-write","pump-committed","pump-committed"]);
  const after = cases[1], root = mkdtempSync(join(dir,"cold-"));
  assert.deepEqual(after.path.map(x=>x.confirmed?.kind??x.prefix.timer.name),["Depot.locate","Depot.inspect","Finish"]);
  const image = kill(after,root);
  const db = new DatabaseSync(join(root,"gamma.sqlite"),{readOnly:true});
  const peer = new DatabaseSync(join(root,"peer.sqlite"),{readOnly:true});
  try {
    const rows = db.prepare("SELECT attempt_id,kind,status,claim_gen FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(Object.values),[
      [1,"Depot.locate","Settled",1],[2,"Depot.inspect","Settled",1],[3,"Depot.archive","Dispatched",1]]);
    const timers = db.prepare("SELECT timer_id,name,due_at_ms,status FROM timers ORDER BY timer_id").all();
    assert.deepEqual(timers.map(Object.values),[[1,"SearchExpired",4000,"Cancelled"],[2,"Finish",1000,"Fired"]]);
    assert.deepEqual(peer.prepare("SELECT request FROM log").all().map(x=>JSON.parse(x.request)),
      [["Depot.archive",image.claim.payload]]);
  } finally { db.close(); peer.close(); }
  const stale = structuredClone(after), wrong = structuredClone(after);
  stale.path.at(-1).prefix.timer.timerId = 1;
  wrong.path.at(-1).prefix.prior.reverse();
  for (const target of [stale,wrong]) assert.throws(()=>kill(target),/Different reads or timer/);
});

test("mutating an earlier settled SQLite generation at the timer decision invalidates recovery", t=>{
  const f = fixture(t,serial), put = "        insertOutbox.run(";
  f.mutate("runtime/src/sqlite-store.ts",put,
    `        if (this.bootId==="first" && cmd.kind==="Depot.archive") this.db.exec("UPDATE outbox SET claim_gen=2 WHERE kind='Depot.inspect'");\n`+put);
  f.run(/Changed or unattributed SQLite settlement/);
});

test("one serial reply can open a read batch whose other request stays in flight",async t=>{
  const gated = lab.replace("external Lab {",`external Lab {
  send readonly locate(lot: String, timeout: Duration) -> Channel(String) | TimedOut`)
    .replace("states v1 {","states v1 { Locating")
    .replace("init() => {",`init() => { send Lab.locate(lot, timeout: 2s) enter Locating }
  state Locating {
    on Stop => enter Stopped
    on Lab.locate::TimedOut => enter Stopped
    on Lab.locate::Channel(name) => {`)
    .replace('Lab.test.first("A",','Lab.test.first(name,')
    .replace("enter Sampling(None)","enter Sampling(None) }");
  const {extra,kill} = await serialProbe(t,gated);
  const [before] = await extra(3);
  const image = kill(before);
  assert.deepEqual(image.trace.map(x=>x.event??x.send),["Init","Lab.locate","Lab.locate::Channel",
    "Lab.test.first","Lab.test.second","Lab.test.first::Result","Finish"]);
  assert.deepEqual(image.saved.settled.map(x=>x.attemptId),[1,2]);
  assert.equal(image.trace[4].reply,undefined);
  assert.equal(image.claim.attemptId,4);
  assert.equal(image.claim.kind,"Lab.file");
  const late = await serialProbe(t,gated.replace('Lab.test.second("B", timeout: 2s)','Lab.test.second("B", timeout: 1s)'));
  assert.deepEqual(await late.extra(3),[]);
});
