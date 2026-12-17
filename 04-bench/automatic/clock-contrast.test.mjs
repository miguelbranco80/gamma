import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {clockContrast,checkedClockContrasts} from "../../compiler/bin/model/clock-contrast.mjs";
import {clockContrastLines,clockTies} from "../../compiler/bin/model/clock-contrast-text.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {timerAlignment} from "../../compiler/bin/model/timer-alignment.mjs";
import {stripped} from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const visit=stripped("04-bench/exp6-first-use/appointments/main.gamma");
const station=`module Station
version 1
type Stop { at_ms: Instant }
event { Pass Ping }
external Gate {
  send unlock(key: String, timeout: Duration, safe_until: Instant)
    -> Opened | Expired | TimedOut | UncertainCrash
}
states v1 { Waiting(Stop) Calling terminal Done terminal Closed }
machine Station() uses Gate {
  init() => enter Waiting(Stop { at_ms: now + 2s })
  state Waiting(s) after 2s => Bell {
    on Bell => enter Closed
    on Ping => stay Waiting(s)
    on Pass => {
      if now >= s.at_ms { enter Closed }
      else {
        send Gate.unlock("a", timeout: 1s, safe_until: s.at_ms)
        enter Calling
      }
    }
  }
  state Calling {
    ignore Pass
    ignore Ping
    on Gate.unlock::Opened => enter Done
    on Gate.unlock::{Expired | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const inclusive=station.replace("now >=", "now >");
const shifted=station.replace("safe_until: s.at_ms","safe_until: now + 2s");
const reset=station.replace("stay Waiting(s)","enter Waiting(s)");

async function fixture(t,source,remote=false) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-clock-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"sample.gamma");
  writeFileSync(file,source);
  const {digest,bindings}=await compile(gamma,file);
  const e={currentTimers:await timerAlignment(gamma,file,digest),eventRules:await eventRules(gamma,file,digest)};
  if (remote) e.remoteRules=await remoteRules(gamma,file,digest);
  const run=()=>clockContrast(gamma,file,digest,e);
  const report=JSON.parse(JSON.stringify(await run()));
  const rows=checkedClockContrasts(report,digest);
  const lines=clockContrastLines(report,digest);
  assert.equal(lines.length,rows.length);
  assert.ok(["sampled","open"].includes(report.status),report.error);
  return {report,rows,lines,run,digest,e,bindings,file};
}

// Independent clock, caller and test adapter. No scripted execution or
// generated evidence is used to decide when the worker should run.
async function example(machine,at,pump,ping=false) {
  let now=0;
  const calls=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"clock",nowMs:()=>now});
  try {
    const r=createRunner(machine,db,{execSend(c){ calls.push([now,c.kind,c.safeUntilMs]);return {tag:"Opened"}; }});
    r.create("gate",{});
    const due=()=>db.findDueTimers("gate",Number.MAX_SAFE_INTEGER)[0]?.dueAtMs;
    assert.equal(due(),2000);
    now=at;
    r.dispatch("gate",{kind:ping?"Ping":"Pass"});
    const queued=db.db.prepare("SELECT safe_until_ms AS date FROM outbox").get()?.date;
    now=pump;
    const {intentsExpired}=await r.pump("gate");
    return [queued,calls,intentsExpired,r.getState("gate").state.tag,due()];
  } finally { db.close(); }
}

test("same caller on each side of a tie and a separate earlier alarm",async t=>{
  const control=await fixture(t,visit);
  assert.equal(control.report.status,"open");
  const tie=await fixture(t,visit.replace("now >=", "now >"));
  assert.equal(tie.rows[0].kind,"tie");
  assert.deepEqual(tie.rows[0].runs.map(r=>[r.input.atMs,r.state.tag]),[
    [2999,"Present"],[3000,"Present"],[3001,"NoShow"],[3000,"NoShow"]]);
  assert.match(tie.lines[0],/3000 ms.*CheckIn.*Present.*Expired.*NoShow.*3001 ms/);
  const earlier=await fixture(t,visit.replace("after 3s","after 2s"));
  assert.equal(earlier.rows[0].kind,"early");
  assert.match(earlier.lines[0],/2000 ms.*Present.*3000 ms/);
  const zero=await fixture(t,visit.replaceAll("3s","0ms"));
  assert.equal(zero.report.status,"open");
  assert.deepEqual(zero.lines,[]);
});

test("brief and decisions show a reproducible choice at equality",async t=>{
  const {file}=await fixture(t,visit.replace("now >=", "now >"));
  const out=file+".audit";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  assert.match(full,/Fresh SQLite examples at the alarm/);
  assert.match(brief(report),/SQLite at 3000 ms · CheckIn finishes in Present · Expired finishes in NoShow/);
  assert.match(decisionLines(report).join("\n"),/At 3001 ms, CheckIn finishes in\s+NoShow/);
  report.evidence.clockContrast.rows[0].runs[1].input.atMs++;
  assert.doesNotMatch(brief(report),/SQLite at 3000 ms/);
  assert.doesNotMatch(decisionLines(report).join("\n"),/At 3001 ms, CheckIn/);
});

test("re-entry moves the active generation without moving the saved date",async t=>{
  const x=await fixture(t,reset);
  assert.deepEqual(x.rows.map(r=>r.kind),["reset"]);
  const [a,b]=x.rows[0].runs;
  assert.equal(a.input.event.timerId,a.alarm.timerId);
  assert.notEqual(b.alarm.timerId,b.timers[0].timerId);
  assert.equal(b.quietAt,2000);
  assert.equal(b.state.value.atMs,b.saved);
  assert.match(x.lines[0],/Ping.*2000 ms.*2001 ms/);
  assert.deepEqual(await example(x.bindings.stationMachine,1,2000,true),[undefined,[],0,"Waiting",2001]);
  const good=await fixture(t,reset.replace("enter Waiting(s)","enter Waiting(Stop { at_ms: now + 2s })"));
  assert.deepEqual(good.rows,[]);
  assert.deepEqual(await example(good.bindings.stationMachine,1,2000,true),[undefined,[],0,"Waiting",2001]);
});

test("queue at the cutoff and call at the cutoff have different histories",async t=>{
  const normal=await fixture(t,station), a=await fixture(t,inclusive), b=await fixture(t,shifted);
  assert.deepEqual(normal.rows,[]);
  assert.deepEqual(a.rows.map(r=>r.kind),["expiry"]);
  assert.deepEqual(b.rows.map(r=>r.kind),["dispatch"]);
  assert.deepEqual(a.rows[0].runs.slice(0,2).map(r=>r.pump.status),["adapter","expired"]);
  assert.match(a.lines[0],/2000 ms.*Gate.unlock.*1999 ms/);
  assert.match(b.lines[0],/2000 ms.*Closed.*1999 ms.*Gate.unlock.*2000 ms/);
  assert.deepEqual(await example(normal.bindings.stationMachine,1999,2000),[2000,[],1,"Closed",undefined]);
  assert.deepEqual(await example(a.bindings.stationMachine,2000,2000),[2000,[],1,"Closed",undefined]);
  assert.deepEqual(await example(a.bindings.stationMachine,1999,1999),[2000,[[1999,"Gate.unlock",2000]],0,"Done",undefined]);
  assert.deepEqual(await example(b.bindings.stationMachine,1999,2000),[3999,[[2000,"Gate.unlock",3999]],0,"Done",undefined]);
  assert.deepEqual(await example(b.bindings.stationMachine,2000,2000),[undefined,[],0,"Closed",undefined]);
});

test("two real replies share a delayed claim, and the answer at the alarm expires",async t=>{
  const app=stripped("04-bench/auto-holdout/field/subtitle/app.gamma");
  const x=await fixture(t,app.replace("now >= w.deadline || !matches(en","now > w.deadline || !matches(en"),true);
  assert.deepEqual(x.rows.map(r=>r.kind),["expiry"]);
  const row=x.rows[0];
  assert.equal(row.prefix.at(-1).claimAtMs,11999);
  assert.equal(row.runs[1].pump.atMs,12000);
  assert.equal(row.runs[1].pump.status,"expired");
  assert.match(x.lines[0],/12000 ms.*Feed.attach.*11999 ms/);
});

test("compare the same reply payload on each lane and isolate equality",async t=>{
  const app=stripped("04-bench/auto-holdout/dispatch/dispatch.gamma");
  const x=await fixture(t,app.replace("now < round.closes { stay Collecting(round with { hill",
    "now <= round.closes { stay Collecting(round with { hill"),true);
  assert.deepEqual(x.rows.map(r=>r.kind),["lanes"]);
  const {prior,runs}=x.rows[0];
  assert.deepEqual(runs.map(r=>r.input.atMs),[9999,10000,10001,9999,10000,10001]);
  for (const r of runs) assert.deepEqual(r.input.event.payload,runs[0].input.event.payload);
  assert.deepEqual(runs[1].state.value.hill.value,runs[1].input.event.payload);
  assert.deepEqual(runs[4].state,prior);
  assert.match(x.lines[0],/10000 ms.*hill.*pier.*9999 ms.*10001 ms/);
  x.e.remoteRules.rows[0].event="missing";
  assert.deepEqual((await x.run()).rows,[]);
});

test("stale files and altered examples cannot supply a highlighted result",async t=>{
  const x=await fixture(t,inclusive);
  assert.equal(x.rows.length,1);
  assert.deepEqual(clockContrastLines(x.report,"other"),[]);
  x.report.rows[0].runs[0].pump.atMs++;
  assert.deepEqual(clockContrastLines(x.report,x.digest),[]);
  x.e.eventRules.rows[0].examples[0].inputs[0].atMs++;
  assert.equal((await x.run()).status,"open");
  writeFileSync(x.file,station);
  assert.equal((await x.run()).status,"unverified");
});

test("a different stored cutoff fails the comparison",async t=>{
  const x=await fixture(t,inclusive);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const result=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET safe_until_ms=safe_until_ms+1");
    return result;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/queue/);
  assert.deepEqual(clockContrastLines(report,x.digest),[]);
});

test("the same terminal tag with different data needs a separate view comparison",async t=>{
  const x=await fixture(t,`module Queue
version 1
event { Enter }
states v1 { Live(Instant) terminal Done(Bool) }
machine Queue() {
  init() => enter Live(now + 1s)
  state Live(at) after 1s => Ring {
    on Ring => enter Done(false)
    on Enter => {
      if now <= at { enter Done(true) } else { enter Done(false) }
    }
  }
}`);
  assert.equal(x.report.status,"open");
  assert.deepEqual(x.lines,[]);
});

test("the scheduled time must agree with the committed generation",async t=>{
  const x=await fixture(t,reset);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const result=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE timers SET due_at_ms=due_at_ms+1 WHERE status='Active'");
    return result;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/timer/);
  assert.deepEqual(clockContrastLines(report,x.digest),[]);
});

test("literal labels and application names do not select a clock comparison",async t=>{
  const renamed=inclusive.replaceAll("Pass","X").replaceAll("Ping","Y").replaceAll("Station","MachineA")
    .replaceAll("Bell","Z").replaceAll("Gate","Worker").replaceAll("unlock","post")
    .replaceAll("at_ms","tick").replaceAll("2s","17ms");
  const x=await fixture(t,renamed);
  assert.deepEqual(x.rows.map(r=>[r.kind,r.event,r.key]),[["expiry","X","saved.tick"]]);
  assert.match(x.lines[0],/X at 17 ms queued Worker.post.*16 ms/);
});

const ballot=`module Ballot
version 1
event { Finish { gain: Option<Nat> } }
states v1 { Running(Instant) terminal High terminal Low terminal Closed }
machine Ballot() {
  init() => enter Running(now + 11ms)
  state Running(at) after 11ms => Ring {
    on Ring => enter Closed
    on Finish(report) => {
      if now > at { enter Closed }
      else {
        match report.gain {
          None => stay Running(at)
          Some(n) => { if n < 7 { enter Low } else { enter High } }
        }
      }
    }
  }
}`;

test("one caller field can select another terminal result at exactly the same time",async t=>{
  const x=await fixture(t,ballot);
  const {runs,alternative}=x.rows[0];
  assert.deepEqual(runs.map(r=>[r.input.atMs,r.state.tag]),[[10,"Low"],[11,"Low"],[12,"Closed"],[11,"Closed"]]);
  const {field,run}=alternative;
  assert.deepEqual(field.path,["gain","value"]);
  assert.ok(field.before<7 && field.after>=7);
  assert.equal(run.input.atMs,11);
  assert.equal(run.state.tag,"High");
  assert.match(x.lines[0],/11 ms.*Finish.*gain.value.*Low.*High.*Ring.*Closed/);
  assert.match(clockTies(x.report,x.digest)[0],/Low.*High.*Closed/);
  for (const [gain,at,expected] of [[0,11,"Low"],[7,11,"High"],[7,12,"Closed"],[null,11,"Closed"]]) {
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"ballot",nowMs:()=>now});
    try {
      const r=createRunner(x.bindings.ballotMachine,db,{});
      r.create("b",{});
      now=at;
      if (gain!==null) r.dispatch("b",{kind:"Finish",payload:{gain:{tag:"Some",value:gain}}});
      await r.pump("b");
      assert.equal(r.getState("b").state.tag,expected);
    } finally { db.close(); }
  }
  run.input.event.payload.gain.value++;
  assert.deepEqual(clockTies(x.report,x.digest),[]);
  assert.deepEqual((await fixture(t,ballot.replace("now >","now >="))).rows,[]);
});

test("two simultaneous edits cannot explain which field changed the outcome",async t=>{
  const both=ballot.replace("gain: Option<Nat>","gain: Option<Nat>, signed: Bool")
    .replace("if n < 7 { enter Low } else { enter High }",
      "if n < 7 && report.signed { enter Low } else if n >= 7 && !report.signed { enter High } else { stay Running(at) }");
  const x=await fixture(t,both);
  assert.equal(x.rows.length,1);
  assert.equal(x.rows[0].alternative,undefined);
});

test("matching state tags do not excuse a changed input at the generated decision",async t=>{
  const x=await fixture(t,ballot);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const gain=args[2].payload?.gain;
    if (gain?.value>=7) gain.value++;
    return dispatchEvent.apply(this,args);
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/Different input/);
  assert.deepEqual(clockContrastLines(report,x.digest),[]);
});
