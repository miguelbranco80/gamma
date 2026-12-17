// Recheck the SMT evidence, then use independent clock schedules and
// fresh stores. These expectations do not use the proposed input trace.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {checkedFixedAlarm,fixedAlarm,fixedAlarmLines} from "../../compiler/bin/model/fixed-alarm.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {edits} from "../sprint/edits.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {fixture as changedHost} from "./recovery-fixture.mjs";

const read=name=>readFileSync(join(import.meta.dirname,name),"utf8");
const sprint=read("../sprint/packet/baseline.gamma");
const stray=body=>sprint.replace("stay Waiting(cutoff)",body);
const room=`module Room
version 1
type Booking { until_ms: Instant, backup: Option<Instant>, count: Nat }
event { Touch Amend { date: Instant } Pass }
states v1 { Reserved(Booking) terminal Done }
machine Room {
  init() => enter Reserved(Booking { until_ms: now + 7s, backup: None, count: 0 })
  state Reserved(b) after 12s => Close {
    on Touch => stay Reserved(b with { count: b.count + 1 })
    on Amend(a) => if a.date == b.until_ms { stay Reserved(b with { until_ms: a.date }) }
      else { stay Reserved(b) }
    ignore Pass
    on Close => enter Done
  }
}`;

async function check(t,source,status="proved") {
  const {file,dir}=fixture(t,source);
  const {bindings,digest}=await compile(gamma,file);
  const r=JSON.parse(JSON.stringify(await fixedAlarm(gamma,file,digest,{},dir)));
  assert.equal(r.status,status,r.error);
  const claim=checkedFixedAlarm(r,digest),[line]=fixedAlarmLines(r,digest);
  if (status==="open") {
    assert.equal(claim,undefined);
    assert.equal(line,undefined);
  } else {
    assert.deepEqual(claim,r.claim);
    assert.ok(line);
    const script=readFileSync(join(dir,r.proof.file),"utf8");
    assert.equal(hash(script),r.proof.digest);
    assert.ok(script.includes(digest));
    const results=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split("\n");
    assert.deepEqual(results,r.proof.expected);
    assert.equal(results.slice(2).every(x=>x==="unsat"),status==="proved");
  }
  return {r,claim,line,dir,file,digest,bindings};
}

test("stray reports before, at and after the deadline, then a genuinely late pump",async t=>{
  const {r,claim,line,bindings:{rallyMachine:m},dir}=await check(t,sprint);
  assert.deepEqual(claim.routes.map(x=>[x.event,x.kind]),[["Second","stay"],["Second","exit"],["Finish","exit"]]);
  assert.deepEqual(r.example.reopened.map(x=>[x.timerId,x.dueAtMs,x.dates.saved,x.ready]),
    [[1,90037,90037,false],[1,90037,90037,false],[1,90037,90037,true]]);
  assert.match(line,/same-database restarts keep the original Finish timer, due time and saved date/);
  assert.match(line,/fire late/);
  assert.ok(line.length<=126);
  const dbPath=join(dir,"race.db"),calls=[];
  const start=1234,due=start+90000;
  const times=[start,...Array.from({length:32},(_,i)=>start+2000*i),due-1,due,due+1,due+8176];
  for (const [i,now] of times.entries()) {
    const db=new SqliteGammaStore({dbPath,bootId:"restart-"+i,nowMs:()=>now});
    try {
      const runner=createRunner(m,db,{execSend(c) {
        calls.push([now,c.kind,c.payload.score]);
        return {tag:"Saved",value:c.payload.score};
      }});
      if (!i) runner.create("r",{heat:"east",bib:"8",first:{elapsed:10,misses:2}});
      else if (i<times.length-1) {
        const payload={heat:"east",bib:"wrong-"+i,run:{elapsed:1,misses:0}};
        assert.ok(runner.dispatch("r",{kind:"Second",eventId:"id-"+i,payload}).accepted);
      }
      assert.deepEqual(runner.getState("r").state,{tag:"Waiting",value:due});
      assert.deepEqual(db.findDueTimers("r",Number.MAX_SAFE_INTEGER).map(t=>[t.timerId,t.name,t.dueAtMs]),[[1,"Finish",due]]);
      assert.equal(runner.wake("r").kind,now<due?"DueAt":"RunnableNow");
      assert.deepEqual(calls,[]);
      if (i===times.length-1) {
        assert.equal((await runner.pump("r")).timersFired,1);
        assert.equal((await runner.pump("r")).timersFired,0);
        assert.equal(runner.getState("r").state.tag,"Posted");
      }
    } finally { db.close(); }
  }
  assert.deepEqual(calls,[[due+8176,"Board.post",{heat:"east",bib:"8",attempt:1,millis:5010}]]);
});

test("the generation, its due date, and the saved Instant can change independently",async t=>{
  for (const [body,id,due,saved,pattern] of [
    ["enter Waiting(cutoff)",2,90038,90037,/replaced Finish.*90037 → 90038.*unchanged/],
    ["stay Waiting(now + 90s)",1,90037,90038,/changed the saved date.*Finish unchanged/],
    ["enter Waiting(now + 90s)",2,90038,90038,/replaced Finish.*Saved time changed/],
    ["if now + 90s == cutoff { enter Waiting(cutoff) } else { stay Waiting(cutoff) }",
      2,90037,90037,/replaced Finish.*Same due time/]
  ]) {
    const {r,line}=await check(t,stray(body),"moved");
    const {before,after,event}=r.example.change;
    assert.deepEqual([before.timerId,before.dueAtMs,before.dates.saved],[1,90037,90037]);
    assert.deepEqual([event,after.timerId,after.dueAtMs,after.dates.saved],["Second",id,due,saved]);
    assert.match(line,pattern);
  }
});

test("ignore, unrelated state changes, guarded equality and optional dates",async t=>{
  const {r,claim}=await check(t,room);
  assert.deepEqual(claim.ignored,["Pass"]);
  assert.deepEqual(claim.dates,[{key:"saved.until_ms"},{key:"saved.backup.#Some",marker:"saved.backup.#isSome"}]);
  assert.deepEqual(r.example.reopened.at(-1).dates,{"saved.until_ms":7037,"saved.backup.#Some":null});
  assert.equal(r.example.reopened.at(-1).dueAtMs,12037);
  const moved=await check(t,room.replace("a.date == b.until_ms","a.date != b.until_ms"),"moved");
  assert.deepEqual(moved.r.example.change.dates,["saved.until_ms"]);
  const option=await check(t,room.replace("else { stay Reserved(b) }","else { stay Reserved(b with { backup: Some(a.date) }) }"),"moved");
  assert.deepEqual(option.r.example.change.dates,["saved.backup.#Some"]);
  assert.match(option.line,/from absent to/);
  const dormant=await check(t,room.replace("b.count + 1","b.count + 1, backup: None")
    .replace("backup: None, count: 0","backup: Some(now), count: 0"),"moved");
  assert.match(dormant.line,/ to absent/);
});

test("a route returning from a different tag and an impossible reentry",async t=>{
  const detour=`module Detour
version 1
event { Toggle }
states v1 { Open Paused terminal Closed }
machine Detour {
  init() => enter Open
  state Open after 10ms => End {
    on Toggle => enter Paused
    on End => enter Closed
  }
  state Paused { on Toggle => enter Open }
}`;
  const {r}=await check(t,detour,"moved");
  assert.deepEqual(r.example.reopened.map(x=>[x.state,x.timerId]),[["Open",1],["Paused",undefined],["Open",2]]);
  const kept=await check(t,stray("if now < now { enter Waiting(cutoff) } else { stay Waiting(cutoff) }"));
  const entry=kept.claim.routes.find(r=>r.kind==="entry");
  assert.equal(kept.r.proof.expected[entry.check],"unsat");
});

test("reply handlers count even without callers, and a timer stay spends the alarm",async t=>{
  const scales=read("scales.gamma");
  const {claim}=await check(t,scales);
  assert.ok(claim.routes.some(x=>x.kind==="stay" && x.event==="Scale.weigh.entry::Weight"));
  const swap=edit=>scales.replace("stay Checking(w with { weighed: true })",edit);
  for (const [edit,id,due,date] of [["enter Checking(w)",2,49,48],["stay Checking(w with { deadline: now })",1,48,38]]) {
    const {r,line}=await check(t,swap(edit),"moved");
    const {claimAtMs,atMs,event}=r.example.inputs[1];
    assert.deepEqual([claimAtMs,atMs,event.attemptId,event.claimGen,event.payload],[37,38,1,1,3127]);
    const {after}=r.example.change;
    assert.deepEqual([after.timerId,after.dueAtMs,after.dates["saved.deadline"]],[id,due,date]);
    assert.match(line,/simulated Scale.weigh.entry::Weight/);
  }
  for (const source of [
    swap("enter Checking(w)").replace("now <= w.deadline - 4ms","now >= w.deadline"),
    scales.replace("entry::TimedOut => enter Held","entry::TimedOut => enter Checking(w)"),
    room.replace("on Close => enter Done","on Close => stay Reserved(b)"),
    room.replace("on Close => enter Done","ignore Close"),
    room.replace("ignore Pass","defer Pass"),
    room.replace("init() => enter","init() => if now == now { enter").replace("count: 0 })","count: 0 }) } else { enter Done }")
  ]) await check(t,source,"open");
});

test("a different build or changed evidence cannot supply the line",async t=>{
  const {r,file,digest}=await check(t,sprint);
  for (const mut of [q=>q.claim.delayMs++,q=>q.claim.dates.pop(),q=>q.claim.routes.pop(),
    q=>q.proof.expected.pop(),q=>q.status="moved",q=>q.example.reopened[1].timerId++,
    q=>q.example.inputs.pop(),q=>q.proof.digest="changed",q=>delete q.evidence]) {
    const q=structuredClone(r);
    mut(q);
    assert.equal(checkedFixedAlarm(q,digest),undefined);
    assert.deepEqual(fixedAlarmLines(q,digest),[]);
  }
  assert.equal(checkedFixedAlarm(r,"other"),undefined);
  assert.equal((await fixedAlarm(gamma,file,"other")).status,"unverified");
});

test("a changed timer at creation, during a stay or on close invalidates the rule",async t=>{
  for (const [from,to] of [
    ["insertTimer.run(instanceId, t.name, dueAt);","insertTimer.run(instanceId, t.name, dueAt + 1);"],
    ["const stateJson = JSON.stringify(res.nextState);",
      'if (!res.entered) this.db.exec("UPDATE timers SET timer_id=timer_id+1"); const stateJson = JSON.stringify(res.nextState);'],
    ["this.db.close();",'this.db.exec("UPDATE timers SET due_at_ms=due_at_ms+1"); this.db.close();']
  ]) {
    const {dir,mutate}=changedHost(t,sprint);
    mutate("runtime/src/sqlite-store.ts",from,to);
    const file=join(dir,"app.gamma"),{digest}=await compile(gamma,file);
    const mod=await import(pathToFileURL(join(dir,"compiler/bin/model/fixed-alarm.mjs")));
    const r=await mod.fixedAlarm(gamma,file,digest);
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,/SQLite alarm/);
    assert.deepEqual(mod.fixedAlarmLines(r,digest),[]);
  }
});

test("the induction needs preservation on reopen, stay and firing",t=>{
  const bundled=resolve(import.meta.dirname,"../../tools/lean-4.22.0/bin/lean");
  const lean=process.env.LEAN??(existsSync(bundled)?bundled:"lean");
  const {dir}=fixture(t,sprint),file=join(dir,"FixedAlarm.lean"),law=read("FixedAlarm.lean");
  function audit(source) {
    writeFileSync(file,source);
    const r=spawnSync(lean,["-DwarningAsError=true",file],{encoding:"utf8",timeout:20000});
    assert.ifError(r.error);
    return r;
  }
  const ok=audit(law);
  assert.equal(ok.status,0,ok.stderr+ok.stdout);
  assert.equal(ok.stdout.trim(),"'FixedAlarm.original' does not depend on any axioms");
  for (const [from,to] of [["boot := id","active := none, boot := id"],["else w.active","else d.arm"],
    ["d.fired = false","d.fired = true"],["d.entered = false","d.entered = true"],
    ["dates d.next = dates s","dates d.next = dates d.next"]]) {
    const bad=audit(law.replaceAll(from,to));
    assert.equal(bad.status,1,bad.stderr+bad.stdout);
    assert.match(bad.stdout,/error:/);
  }
});

test("one of the twenty independent desk edits replaces the original timer",async t=>{
  const changes=edits.filter(e=>e.target==="source");
  assert.equal(changes.length,20);
  for (const {id,before,after} of changes) {
    assert.ok(sprint.includes(before));
    const moved=id==="404c187c461c";
    const {file,dir}=await check(t,sprint.replace(before,after),moved?"moved":"proved");
    if (moved) {
      const out=join(dir,"review");
      const result=execFileSync(gamma,["review",file,"--out",out,"--brief"],{encoding:"utf8"});
      const r=JSON.parse(readFileSync(join(out,"report.json")));
      const [line]=fixedAlarmLines(r.evidence.fixedAlarm,r.evidence.currentInduction.digest);
      assert.equal(r.status,"analyzed");
      assert.match(line,/Second replaced Finish.*90037 → 90038.*Saved time unchanged/);
      assert.equal(result.split("\n")[1],"  "+line);
    }
  }
});
