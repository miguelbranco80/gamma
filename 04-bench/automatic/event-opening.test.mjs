// Expected dates and admissible integers come from the test, independently
// of both projections and the generated SQLite replay.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {ArithmeticError,createRunner,RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {checkedOpening,eventOpening} from "../../compiler/bin/model/event-opening.mjs";
import {openingLines} from "../../compiler/bin/model/event-opening-text.mjs";
import {launchIntervals} from "../../compiler/bin/model/launch-intervals.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {fixture as changedHost} from "./recovery-fixture.mjs";

const sprint=readFileSync(join(import.meta.dirname,"../sprint/packet/baseline.gamma"),"utf8");
const other=`module Auction
version 1
type Bid = Int where self >= -2 && self <= 5 && self != 1
type Quote { asking_price: Bid, firm: Bool }
event { Raise { new_offer: Quote } }
states v1 { Open(Instant) terminal Closed }
machine Auction {
  init(first_offer: Quote) => enter Open(now + 7s)
  state Open(end_at) after 12s => Stop {
    on Raise(change) => stay Open(end_at)
    on Stop => enter Closed
  }
}`;

async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const {bindings,digest}=await compile(gamma,file);
  const e={launchIntervals:await launchIntervals(gamma,file,digest,dir)};
  const r=await eventOpening(gamma,file,digest,e,dir);
  assert.equal(r?.status,"proved",r?.error);
  const c=checkedOpening(JSON.parse(JSON.stringify(r)),digest);
  assert.deepEqual(c,r.claim);
  const script=readFileSync(join(dir,r.proof.file),"utf8");
  assert.equal(hash(script),r.proof.digest);
  assert.ok(script.includes(digest));
  const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers,["sat","unsat","sat","unsat","unsat"]);
  assert.deepEqual(answers,r.proof.expected);
  return {r,c,bindings,e,file,digest};
}

test("start saves an Instant and arms an alarm independently, without sending a request",async t=>{
  for (const [source,delayMs,cutoffMs] of [
    [sprint,90000,90000],
    [sprint.replace("after 90s","after 86s"),86000,90000],
    [sprint.replace("now + 90s","now + 93s"),90000,93000]
  ]) {
    const {r,c,digest,bindings:{rallyMachine:m}}=await inspect(t,source);
    const [opening,,elapsed,misses]=openingLines(r,digest);
    assert.equal(opening,"Committed start → Waiting without a request. Saved start time + "+cutoffMs/1000+
      "s. Finish due at start time + "+delayMs/1000+"s.");
    assert.match(elapsed,/start.first.elapsed, input.run.elapsed · Elapsed · 1\.\.600000/);
    assert.match(misses,/start.first.misses, input.run.misses · Misses · 0\.\.20/);
    assert.deepEqual([c.state,c.alarm,c.delayMs,c.cutoffMs,c.caller,c.requests],
      ["Waiting","Finish",delayMs,cutoffMs,"Second",[]]);
    const {start,caller}=r.example;
    assert.ok(start.input.atMs>0);
    assert.equal(start.timers[0].due,start.input.atMs+delayMs);
    assert.equal(start.state.value,start.input.atMs+cutoffMs);
    assert.deepEqual(start.views.v1,{status:"Waiting",attempt:0,millis:0});
    assert.equal(caller.input.event.kind,"Second");
    assert.equal(caller.state.tag,"Sending");
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"alarm",nowMs:()=>1234});
    try {
      const runner=createRunner(m,store,{execSend:assert.fail});
      runner.create("r",{heat:"A",bib:"T",first:{elapsed:1,misses:0}});
      assert.deepEqual(store.getState("r").state,{tag:"Waiting",value:1234+cutoffMs});
      assert.deepEqual(store.findDueTimers("r",Number.MAX_SAFE_INTEGER).map(t=>[t.name,t.dueAtMs]),
        [["Finish",1234+delayMs]]);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n,0);
    } finally { store.close(); }
  }
});

test("both channels reject the newly excluded upper endpoint, independently of commit",async t=>{
  for (const upper of [600000,599999]) {
    const source=upper===600000?sprint:sprint.replace("self <= 600000","self < 600000");
    const {c,r,bindings:{rallyMachine:m}}=await inspect(t,source);
    assert.deepEqual(c.bounds.map(x=>[x.field,x.type,x.base,x.intervals]),[
      ["start.first.elapsed","Elapsed","Nat",[[1,upper]]],["start.first.misses","Misses","Nat",[[0,20]]],
      ["input.run.elapsed","Elapsed","Nat",[[1,upper]]],["input.run.misses","Misses","Nat",[[0,20]]]
    ]);
    assert.equal(c.fields.length,8);
    assert.equal(r.probes.length,8);
    assert.ok(r.probes.every(x=>!x.missingAccepted));
    const args={heat:"D",bib:"8",first:{elapsed:upper,misses:20}};
    const event={kind:"Second",payload:{heat:"D",bib:"8",run:{elapsed:upper,misses:0}}};
    m.protocol.arguments(args);
    m.protocol.event(event);
    assert.throws(()=>m.protocol.arguments({...args,first:{elapsed:upper+1,misses:0}}),RefinementError);
    assert.throws(()=>m.protocol.event({...event,payload:{...event.payload,run:{elapsed:upper+1,misses:0}}}),RefinementError);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"late",nowMs:()=>Number.MAX_SAFE_INTEGER});
    try {
      assert.throws(()=>db.createInstance(m,"late",args),ArithmeticError);
      assert.equal(db.getState("late"),null);
    } finally { db.close(); }
  }
});

test("init-only arguments, translated wire names and a hole survive a different program",async t=>{
  const {r,c,digest}=await inspect(t,other);
  assert.match(openingLines(r,digest).at(-1),/Bid · -2\.\.0 or 2\.\.5/);
  assert.deepEqual([c.state,c.alarm,c.caller,c.cutoffMs,c.delayMs],["Open","Stop","Raise",7000,12000]);
  assert.deepEqual(c.bounds.map(x=>x.field),["init.first_offer.asking_price","input.new_offer.asking_price"]);
  for (const x of c.bounds) assert.deepEqual(x.intervals,[[-2,0],[2,5]]);
});

test("transparent Nat aliases admit exactly the nonnegative safe integers",async t=>{
  const {r,c}=await inspect(t,other.replace("Int where self >= -2 && self <= 5 && self != 1","Nat"));
  assert.equal(r.proof.validation,undefined);
  assert.deepEqual(c.bounds.map(x=>x.intervals),[[[0,Number.MAX_SAFE_INTEGER]],[[0,Number.MAX_SAFE_INTEGER]]]);
});

test("a start that queues a write cannot earn a request-free opening",async t=>{
  const source=other.replace("event {",
    "external Audit { send record(bid: Bid, timeout: Duration) -> Logged | TimedOut | UncertainCrash }\nevent {")
    .replace("machine Auction {","machine Auction uses Audit {")
    .replace("=> enter Open(now + 7s)","=> { send Audit.record(first_offer.asking_price, timeout: 1s) enter Open(now + 7s) }")
    .replace("on Stop =>","on Audit.record::{Logged | TimedOut | UncertainCrash} => stay Open(end_at)\n    on Stop =>");
  const {file}=fixture(t,source),{digest}=await compile(gamma,file);
  const r=await eventOpening(gamma,file,digest);
  assert.equal(r.status,"open");
  assert.match(r.error,/without requests/);
  assert.equal(checkedOpening(r,digest),undefined);
});

test("an absent declaration, dependent field or omitted caller field stays open",async t=>{
  for (const source of [
    other.replace("event { Raise { new_offer: Quote } }",
      "type Later = Int where self >= 4\nevent { Raise { new_offer: Later } }"),
    other.replace("event { Raise { new_offer: Quote } }",
      "type Narrow = Quote where self.asking_price > 0\nevent { Raise { new_offer: Narrow } }"),
    other.replace("new_offer: Quote","new_offer: Quote, note: List<Int>"),
    other.replace("new_offer: Quote","new_offer: Option<Quote>"),
    other.replace("now + 7s","if first_offer.firm { now + 7s } else { now + 3s }")
  ]) {
    const {file}=fixture(t,source),{digest}=await compile(gamma,file);
    const r=await eventOpening(gamma,file,digest);
    assert.equal(r?.status,"open",r?.error);
    assert.equal(checkedOpening(r,digest),undefined);
  }
});

test("changed proof, witness or program withholds the claim",async t=>{
  const {file,digest,r,e}=await inspect(t,sprint);
  for (const change of [
    q=>q.claim.cutoffMs++,q=>q.claim.delayMs--,q=>q.claim.fields.pop(),q=>q.claim.bounds[2].intervals[0][1]--,
    q=>q.example.start.timers[0].due++,q=>delete q.example.caller,q=>q.probes.pop(),
    q=>q.proof.expected.pop(),q=>q.proof.digest="changed",q=>delete q.proof.validation,q=>q.status="disagreement"
  ]) {
    const q=structuredClone(r);
    change(q);
    assert.equal(checkedOpening(q,digest),undefined,String(change));
    assert.deepEqual(openingLines(q,digest),[]);
  }
  assert.equal(checkedOpening(r,"other"),undefined);
  assert.equal((await eventOpening(gamma,file,"stale",e)).status,"unverified");
  const x=structuredClone(e.launchIntervals);
  x.rows[0].intervals[0][1]--;
  assert.equal((await eventOpening(gamma,file,digest,{launchIntervals:x})).status,"open");
  // Even if the local evidence hash is recomputed, the handler projection
  // must agree on the entire numeric product.
  const {evidence,...body}=x;
  x.evidence=hash(JSON.stringify(body));
  const again=await eventOpening(gamma,file,digest,{launchIntervals:x});
  assert.equal(again.status,"open");
  assert.match(again.error,/Incomplete opening proof/);
});

test("a changed timer row or a caller bypass in the host contradicts the opening",async t=>{
  for (const [path,from,to,error] of [
    ["sqlite-store.ts","insertTimer.run(instanceId, t.name, dueAt);",
      "insertTimer.run(instanceId, t.name, dueAt + 1);",/timers/],
    ["protocol.ts","let variants = layout.events;",
      "if (event.payload?.run?.elapsed === 600001) return; let variants = layout.events;",/input.run.elapsed = 600001/]
  ]) {
    const {dir,mutate}=changedHost(t,sprint);
    mutate("runtime/src/"+path,from,to);
    const file=join(dir,"app.gamma"),{digest}=await compile(gamma,file);
    const probe=await import(pathToFileURL(join(dir,"compiler/bin/model/event-opening.mjs")));
    const r=await probe.eventOpening(gamma,file,digest);
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,error);
    assert.equal(checkedOpening(r,digest),undefined);
  }
});
