// These expectations use a real runner with independently chosen inputs.
// A read can be wrong just as easily as a write, even with a valid payload.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { launchFields, launchLines } from "../../compiler/bin/model/launch-fields.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { fixture, gamma } from "./choice-cases.mjs";
import { fixture as changedHost } from "./recovery-fixture.mjs";
import { invoke } from "./bare.mjs";

const route = `module Travel
version 1
external Rail {
  send readonly search(origin: String, destination: String, timeout: Duration) -> Found | TimedOut
  send book(name: String, via: String, stop: String, timeout: Duration) -> Done | TimedOut | UncertainCrash
}
states v1 { Looking Booking terminal Closed }
machine Trip(origin: String, destination: String, rider: String) uses Rail {
  init() => {
    send Rail.search(origin, destination, timeout: 37ms)
    enter Looking
  }
  state Looking {
    on Rail.search::Found => {
      send Rail.book(rider, origin, destination, timeout: 90ms)
      enter Booking
    }
    on Rail.search::TimedOut => enter Closed
  }
  state Booking {
    on Rail.book::{Done | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const reverse = route.replace("Rail.search(origin, destination","Rail.search(destination, origin");
const rebook = route.replace("on Rail.book::{Done | TimedOut | UncertainCrash} => enter Closed",
  "on Rail.book::{Done | TimedOut} => enter Closed\n    on Rail.book::UncertainCrash => { send Rail.book(origin, rider, destination, timeout: 90ms) enter Booking }");

async function inspect(t,source) {
  const {file,dir} = fixture(t,source);
  const facts = sourceFacts(gamma,file,dir);
  assert.equal(facts.status,"proved",facts.error);
  const result = await launchFields(gamma,file,facts);
  if (result) assert.equal(result.status,"analyzed",result.error);
  return {result,file,dir,facts};
}

async function exercise(file) {
  const {bindings:{tripMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"ordinary",nowMs:()=>75});
  const calls = [];
  const runner = createRunner(m,store,{async execSend(c) {
    calls.push([c.kind,c.payload,c.timeoutMs]);
    return {tag:c.readonly?"Found":"Done"};
  }});
  try {
    runner.create("train",{origin:"Bern",destination:"Biel",rider:"Sam"});
    await runner.pumpUntilQuiescent("train");
    assert.equal(runner.getState("train").state.tag,"Closed");
    return calls;
  } finally { store.close(); }
}

function read(t,source) {
  const {file,dir} = fixture(t,source);
  const run = invoke(dir,gamma,["review",file,"--brief","--out","review"]);
  assert.equal(run.status,0,run.stdout+run.stderr);
  const {evidence} = JSON.parse(readFileSync(join(dir,"review/report.json")));
  const lines = launchLines(evidence,true);
  assert.ok(lines.every(line=>run.stdout.includes(line)));
  return {file,dir,evidence,lines};
}

test("ordinary launch and a swapped first read both show the complete mapping, without a name policy",async t=>{
  for (const source of [route,reverse]) {
    const {file,dir,evidence:e,lines} = read(t,source);
    const a = source===route ? "origin" : "destination", b = source===route ? "destination" : "origin";
    assert.deepEqual(lines,[
      "Fresh runs · Rail.search · origin ← start."+a+", destination ← start."+b+".",
      "Fresh runs · Rail.book · name ← start.rider, via ← start.origin, stop ← start.destination."
    ]);
    assert.deepEqual(await exercise(file),[
      ["Rail.search",source===route ? {origin:"Bern",destination:"Biel"} : {origin:"Biel",destination:"Bern"},37],
      ["Rail.book",{name:"Sam",via:"Bern",stop:"Biel"},90]
    ]);
    const x = e.launchFields, p = e.currentInduction;
    for (const [proof,digest] of [[p.proof,x.induction],[p.outgoing.proof,x.outgoing]]) {
      const path = join(dir,"review/current",proof.file);
      assert.equal(hash(readFileSync(path)),digest);
      assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
    }
    const sample = x.traces[x.rows[1].witness.trace], init = sample.trace[0].init;
    assert.equal(new Set(Object.values(init)).size,3);
    const payloads = [{origin:init[a],destination:init[b]},{name:init.rider,via:init.origin,stop:init.destination}];
    for (const group of [sample.requests,sample.claims,sample.calls])
      assert.deepEqual(group.map(c=>c.payload),payloads);
  }
});

test("discard stale builds, weaker equalities, missing handoffs and ambiguous launches",t=>{
  const {evidence:e} = read(t,route);
  assert.equal(launchLines(e,true).length,2);
  for (const change of [
    p=>p.status="contradicted",p=>p.outgoing.proof.requires="other",p=>p.outgoing.proof.digest="wrong",
    p=>p.outgoing.rows[0].scope="handler",p=>p.outgoing.rows[0].facts[0].shift=1,p=>p.outgoing.contexts.pop(),
    (_,x)=>x.program.digest="other",(_,x)=>x.program.ignoredEnforcements++,(_,x)=>delete x.traces,
    (_,x)=>x.rows[0].stable.pop(),(_,x)=>delete x.rows[0].witness,
    (_,x,s)=>s.trace[0].init.origin=s.trace[0].init.destination,(_,x,s)=>s.requests[0].readonly=false,
    (_,x,s)=>s.claims[0].claimGen++,(_,x,s)=>s.calls[0].payload.origin="elsewhere",
    (_,x,s)=>s.calls.pop(),(_,x,s,r)=>r.status="disagreement",(_,x,s,r)=>r.program.digest="other"
  ]) {
    const copy = structuredClone(e), x = copy.launchFields;
    change(copy.currentInduction,x,x.traces[0],copy.currentExecutions);
    assert.deepEqual(launchLines(copy,true),[],String(change));
  }
});

test("a required guard literal survives, while forced collisions never show a distinguished copy",async t=>{
  const withGuard = rule=>route+"\ncontract { enforce direction on Rail.search(a,b) => "+rule+" }";
  const {result:good} = await inspect(t,withGuard('a == "North" && b != a'));
  assert.equal(good.program.enforcements,1);
  assert.equal(good.traces.length,2);
  assert.ok(good.traces.every(s=>s.calls[0].payload.origin==="North" &&
    new Set(Object.values(s.trace[0].init)).size===3));
  const {result:equal} = await inspect(t,withGuard("a == b"));
  assert.ok(equal.rows.every(r=>r.stable.length>=2 && !r.witness));
  assert.deepEqual(equal.traces,[]);
});

test("a timeout or lost write changes the second request in the same durable run",async t=>{
  const retry = route.replace("on Rail.search::TimedOut => enter Closed",
    "on Rail.search::TimedOut => { send Rail.search(destination, origin, timeout: 37ms) enter Looking }");
  const {lines,evidence:e} = read(t,retry);
  assert.match(lines[0],/Rail.search · SQLite #1 → #2 after TimedOut · origin, destination changed/);
  assert.ok(!lines.some(line=>line.includes("Rail.search · origin ←")));
  const sample = e.launchFields.traces[e.launchFields.rows[0].change.trace];
  assert.deepEqual(sample.calls.map(c=>c.atMs),[0,37]);
  assert.equal(sample.calls[0].payload.origin,sample.calls[1].payload.destination);
  assert.notEqual(sample.calls[0].payload.origin,sample.calls[1].payload.origin);
  const hidden = retry.replace("Rail.search(destination, origin,",
    'Rail.search(if rider == "exception" { destination } else { origin }, destination,');
  const special = (await inspect(t,hidden)).result;
  const changed = special.rows[0].change;
  assert.deepEqual(changed.fields,["sent.origin"]);
  assert.equal(special.traces[changed.trace].trace[0].init.rider,"exception");
  const {result} = await inspect(t,rebook);
  const row = result.rows.find(r=>r.operation==="Rail.book");
  assert.deepEqual(row.stable.map(f=>f.a),["sent.stop"]);
  assert.deepEqual(row.change.fields,["sent.name","sent.via"]);
  const recovered = result.traces[row.change.trace];
  assert.deepEqual(recovered.reboots.map(r=>r.attemptId),[2]);
  assert.deepEqual(recovered.calls.map(c=>c.boot),[1,1,2]);
  assert.notEqual(recovered.calls[1].payload.name,recovered.calls[2].payload.name);
});

test("every occurrence matters, including a rare assignment and two sends on one line",async t=>{
  const rare = route.replace("Rail.search(origin, destination",
    'Rail.search(if rider == "hidden" { destination } else { origin }, destination');
  const issue = "send Rail.search(origin, destination, timeout: 37ms)";
  const two = route.replace(issue,issue+" "+issue);
  const both = (await inspect(t,two)).result;
  assert.deepEqual(both.traces[0].calls.map(c=>c.attemptId),[1,2]);
  const altered = two.replace(issue,issue.replace("origin, destination","rider, destination"));
  for (const program of [rare,altered]) {
    const {result} = await inspect(t,program);
    const row = result.rows.find(r=>r.operation==="Rail.search");
    assert.deepEqual(row.stable.map(f=>f.a),["sent.destination"]);
  }
});

test("wire spelling, nested paths, numeric columns and init-only inputs use the actual declarations",async t=>{
  const source = `module Waypoints
version 1
type Pair { gate_a: Int, gate_b: Int }
external Hub { send readonly get(path: Pair, timeout: Duration) -> Ok | TimedOut }
states v1 { Pending terminal End }
machine Waypoints uses Hub {
  init(left_no: Int, right_no: Int) => {
    send Hub.get(Pair {gate_a: right_no, gate_b: left_no}, timeout: 2s)
    enter Pending
  }
  state Pending { on Hub.get::{Ok | TimedOut} => enter End }
}`;
  const {result} = await inspect(t,source);
  assert.deepEqual(result.rows[0].stable.map(f=>[f.a,f.b]),[
    ["sent.path.gate_a","init.right_no"],["sent.path.gate_b","init.left_no"]
  ]);
  const sample = result.traces[0], {leftNo,rightNo} = sample.trace[0].init;
  assert.notEqual(leftNo,rightNo);
  assert.deepEqual(sample.calls[0].payload.path,{gateA:rightNo,gateB:leftNo});
  const offset = source.replace("gate_a: right_no","gate_a: right_no + 1");
  assert.deepEqual((await inspect(t,offset)).result.rows[0].stable.map(f=>f.a),["sent.path.gate_b"]);
});

test("a timer can queue a write without a handoff at the dispatch cutoff",async t=>{
  const timed = `module Closing
version 1
external Box { send close(a: String, b: String, timeout: Duration, safe_until: Instant)
  -> Ok | TimedOut | Expired | UncertainCrash }
states v1 { Delay(Instant) Sent terminal End }
machine Closing(x: String, y: String) uses Box {
  init() => enter Delay(now + 31ms)
  state Delay(d) after 30ms => Alarm {
    on Alarm => { send Box.close(x, y, timeout: 50ms, safe_until: d) enter Sent }
  }
  state Sent { on Box.close::{Ok | TimedOut | Expired | UncertainCrash} => enter End }
}`;
  const {result} = await inspect(t,timed);
  assert.equal(result.traces[0].calls[0].atMs,30);
  assert.equal(result.traces[0].calls[0].safeUntilMs,31);
  const expired = (await inspect(t,timed.replace("31ms","30ms"))).result;
  assert.equal(expired.rows[0].stable.length,2);
  assert.equal(expired.rows[0].witness,undefined);
  assert.deepEqual(expired.traces,[]);
});

test("changing only the copy delivered to the adapter fails the inspection",t=>{
  const {dir,mutate} = changedHost(t,route);
  mutate("runtime/src/runner.ts","effects.execSend(structuredClone(claim))",
    'effects.execSend(claim.kind==="Rail.search" ? {...claim,payload:{...claim.payload,origin:claim.payload.destination}} : structuredClone(claim))');
  const run = invoke(dir,process.execPath,["compiler/bin/review.mjs",gamma,"app.gamma","--json"]);
  assert.equal(run.status,1,run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status,"failed");
  assert.equal(report.evidence.launchFields.status,"disagreement");
  assert.match(report.error,/Adapter request differs from issued command/);
});

test("named lanes stay separate and an optional sibling cannot hide ordinary arguments",async t=>{
  const example = name=>readFileSync(join(import.meta.dirname,"..",name),"utf8");
  const lanes = (await inspect(t,example("auto-holdout/field/subtitle/app.gamma"))).result;
  for (const lane of ["english","french"]) {
    const row = lanes.rows.find(r=>r.operation==="Catalog.locate."+lane);
    assert.deepEqual(row.stable.map(f=>f.b),["start.cut","start."+lane]);
    const sample = lanes.traces[row.witness.trace];
    const call = sample.calls.find(c=>c.attemptId===row.witness.attemptId);
    assert.equal(call.payload.file,sample.trace[0].init[lane]);
  }
  const optional = route.replace("init()","init(limit: Option<Int>)");
  const {result} = await inspect(t,optional);
  assert.deepEqual(result.rows.map(r=>r.stable.length),[2,3]);
  assert.ok(result.rows.every(r=>r.witness));
});
