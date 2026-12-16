// Compare named matches to committed SQLite data and challenge each
// certificate with Z3. The source examples contain no contract or hints.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { inspectFact } from "../../compiler/bin/model/invariant-samples.mjs";
import { activePayload } from "../../compiler/bin/model/prerequisites.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { substitute } from "../../compiler/bin/model/source-inputs.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function solve(input) {
  const r = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000});
  assert.equal(r.status,0,r.stderr + r.stdout);
  return r.stdout.trim().split(/\r?\n/);
}

function setup(t,source,files={}) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-named-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  for (const [name,data] of Object.entries(files)) writeFileSync(join(dir,name),data);
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  const certificate = readFileSync(join(dir,proof.proof.file),"utf8");
  assert.equal(hash(certificate),proof.proof.digest);
  assert.deepEqual(solve(certificate),["sat","unsat"]);
  const lines = [];
  printInduction(proof,s=>lines.push(s));
  assert.doesNotMatch(lines.join("\n"),/#(is_|as_)/);
  return {file,proof,certificate,lines:lines.join("\n")};
}

function store(t) {
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>0});
  t.after(()=>db.close());
  return db;
}

const answer = ({kind,attemptId,claimGen},tag) => ({kind:kind+"::"+tag,attemptId,claimGen});
const target = (rule,tag) => rule.facts.find(f=>f.a==="saved.target.#is_"+tag && f.b===true);
async function compare(a,b) {
  const result = await sourcePair(gamma,[a.file,b.file],{proof:{status:"unverified"},compatibility:{status:"compatible"},
    previousInduction:a.proof,currentInduction:b.proof});
  assert.equal(result.status,"changed",JSON.stringify(result));
  return result.change;
}

test("both payout drains and the scheduler require the actual saved destination",async t=>{
  const scheduler = setup(t,stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  const payout = setup(t,stripped("04-bench/exp2-payout/payout.gamma"),{
    "approval.gamma":stripped("04-bench/exp2-payout/approval.gamma"),
  });
  for (const {proof} of [scheduler,payout]) {
    assert.deepEqual(proof.gaps,[]);
    const exits = proof.prerequisites.filter(r=>r.from==="Draining" && r.terminal);
    assert.equal(exits.length,proof===payout.proof ? 4 : 2);
    for (const r of exits) assert.ok(target(r,"To"+r.target));
  }
  const plan = inductionPlan(gamma,scheduler.file,scheduler.proof.digest);
  const drain = plan.handlers.find(h=>h.event==="ChildRuntime.cancel_child::Drained");
  const bit = drain.vars["saved.target.#is_ToTimedOut"];
  const reversed = scheduler.certificate.replace("(= "+bit+" true)","(= "+bit+" false)");
  assert.deepEqual(solve(reversed),["sat","sat"]);
  const {bindings:{payoutFlowMachine:m}} = await compile(gamma,payout.file);
  const db = store(t);
  const read = db.db.prepare("SELECT state_json FROM envelopes WHERE id=?");
  for (const last of ["budget","compliance"]) for (const rejected of [true,false]) {
    const id = last+"-"+rejected, first = last==="budget" ? "compliance" : "budget";
    const send = e=>db.dispatchEvent(m,id,e).state;
    db.createInstance(m,id,{req:id,amount:100});
    const pending = db.claimPendingOutbox(id,0);
    const why = "failed-"+first;
    const initial = pending.find(c=>c.kind==="Checks.run_"+first);
    send(rejected ? {...answer(initial,"Fail"),payload:why} : {kind:"Cancel"});
    const cancels = db.claimPendingOutbox(id,0);
    const cancel = which=>answer(cancels.find(c=>c.kind==="Checks.cancel_"+which),"Drained");
    if (!rejected) assert.equal(send(cancel(first)).tag,"Draining");
    const saved = JSON.parse(read.get(id).state_json).value;
    const final = cancel(last);
    const result = send(final);
    assert.deepEqual(result,rejected ? {tag:"Rejected",value:why} : {tag:"Cancelled"});
    const exits = payout.proof.prerequisites.filter(r=>r.event===final.kind && r.terminal);
    for (const r of exits) {
      const misses = r.facts.filter(f=>inspectFact({saved},f));
      assert.deepEqual(misses,r.target===result.tag ? [] : [target(r,"To"+r.target)]);
    }
  }
});

test("a helper and a retry preserve the tag, reversing the constructor reverses the exclusion",async t=>{
  const original = stripped("04-bench/exp2-payout/tests/fixtures/drain.gamma");
  for (const cancel of [false,true]) {
    const app = setup(t,cancel ? original.replace("ToRejected(why)","ToCancelled") : original);
    assert.deepEqual(app.proof.gaps,[]);
    assert.deepEqual(app.proof.states.filter(s=>s.excluded).map(s=>s.tag),[cancel ? "Rejected" : "Cancelled"]);
    const {bindings:{drainMachine:m}} = await compile(gamma,app.file);
    const db = store(t);
    db.createInstance(m,"one",{id:"job"});
    const send = event=>db.dispatchEvent(m,"one",event).state;
    send({kind:"Failed",payload:"why"});
    const ack = tag=>send(answer(db.claimPendingOutbox("one",0)[0],tag));
    assert.equal(ack("UncertainCrash").tag,"Draining");
    assert.deepEqual(ack("Drained"),cancel ? {tag:"Cancelled"} : {tag:"Rejected",value:"why"});
  }
});

const calculation = `module Probe
version 1
type Never = Int where self < 0 && self > 0
type Reading { batch_size: Int }
type Action = Waiting | Count { shift_by: Int } | Data(Result<Option<Reading>,Int>) | Impossible(Never)
fn score(raw: Action) -> Int {
  match raw {
    Waiting => 17
    Count(n) => n.shift_by
    Data(raw) => match raw {
      Err(code) => code
      Ok(raw) => match raw {
        None => 6
        Some(raw) => if raw.batch_size == 7321 { 41 / (raw.batch_size - 7321) } else { 13 }
      }
    }
    Impossible(z) => 1 / z
  }
}
event { Evaluate(Action) }
states v1 { Idle terminal Done(Int) }
machine Probe {
  init() => enter Idle
  state Idle { on Evaluate(q) => enter Done(score(q)) }
}`;

test("pure matches validate only the selected arm and replay the nested arithmetic trap",async t=>{
  const {file,proof} = setup(t,calculation);
  const p = inductionPlan(gamma,file,proof.digest);
  const h = p.handlers.find(h=>h.event==="Evaluate");
  const [{safe}] = h.sites;
  const term = h.routes[0].updates.saved;
  assert.ok(safe && term);
  const {bindings:{probeMachine:m}} = await compile(gamma,file);
  const db = store(t);
  let script = p.smt;
  const results = [];
  const slot = k=>h.vars["input.#"+k];
  function check(payload,assumptions,expected) {
    const id = String(results.length);
    db.createInstance(m,id,{});
    const run = ()=>db.dispatchEvent(m,id,{kind:"Evaluate",payload});
    if (expected===null) {
      assert.throws(run,ArithmeticError);
      assert.deepEqual(db.getState(id).state,{tag:"Idle"});
    } else assert.deepEqual(run().state,{tag:"Done",value:expected});
    // Leave inactive payloads completely unconstrained.
    const inputs = [h.domain,h.valid,slot("is_"+payload.tag),...assumptions];
    const counter = expected===null ? safe : "(or (not "+safe+") (distinct "+term+" "+expected+"))";
    script += "(push 1)\n(assert (and "+inputs.join(" ")+"))\n(check-sat)\n(assert "+counter+")\n(check-sat)\n(pop 1)\n";
    results.push("sat","unsat");
  }
  check({tag:"Waiting"},[],17);
  check({tag:"Count",value:{shiftBy:42}},["(= "+slot("as_Count.shift_by")+" 42)"],42);
  const ok = slot("as_Data.#isOk"), some = slot("as_Data.#Ok.#isSome");
  const selected = activePayload(h.vars,["input.#as_Data.#Ok.#Some.batch_size"],"true");
  const present = "(and "+[slot("is_Data"),ok,some].join(" ")+")";
  assert.deepEqual(solve(p.smt+"(assert (distinct "+selected+" "+present+"))\n(check-sat)\n"),["unsat"]);
  check({tag:"Data",value:{tag:"Err",value:9}},["(not "+ok+")","(= "+slot("as_Data.#Err")+" 9)"],9);
  check({tag:"Data",value:{tag:"Ok",value:{tag:"None"}}},[ok,"(not "+some+")"],6);
  const row = n=>({tag:"Data",value:{tag:"Ok",value:{tag:"Some",value:{batchSize:n}}}});
  for (const n of [0,7320,7321,7322,Number.MAX_SAFE_INTEGER]) {
    check(row(n),[ok,some,"(= "+slot("as_Data.#Ok.#Some.batch_size")+" "+n+")"],n===7321 ? null : 13);
  }
  script += "(assert (and "+h.domain+" "+slot("is_Impossible")+"))\n(check-sat)\n(assert "+h.valid+")\n(check-sat)\n";
  assert.deepEqual(solve(script),[...results,"sat","unsat"]);
  const failure = (await expressionReplay(gamma,file,proof)).firstFailure;
  assert.equal(failure.replayed,true);
  assert.deepEqual(failure.trace[1].event,{kind:"Evaluate",payload:row(7321)});
});

test("a conditional helper can construct an optional result inside a named arm",async t=>{
  const source = `module Select
version 1
type Never = Int where self < 0 && self > 0
type Item = Pick(Option<Result<Int,Never>>) | Skip | Impossible(Never)
fn choose(n: Int) -> Item { if n != 0 { Pick(Some(Ok(n))) } else { Skip } }
fn decode(item: Item) -> Int {
  match item {
    Skip => 8
    Impossible(z) => 1 / z
    Pick(p) => match p {
      None => 0
      Some(r) => match r { Ok(n) => 1 / n Err(z) => 1 / z }
    }
  }
}
event { Run(Int) }
states v1 { Idle terminal Done(Bool) }
machine Select {
  init() => enter Idle
  state Idle { on Run(n) => enter Done(decode(choose(n)) == 0) }
}`;
  const safe = setup(t,source), bad = setup(t,source.replace("n != 0","n >= 0"));
  assert.equal(safe.proof.evaluation.counts.proved,1);
  assert.equal(bad.proof.evaluation.counts.open,1);
  const failure = (await expressionReplay(gamma,bad.file,bad.proof)).firstFailure;
  assert.deepEqual(failure.trace[1].event,{kind:"Run",payload:0});
});

test("an inactive Option cannot supply a named tag or a borrowed argument",async t=>{
  const src = `module Desk
version 1
type Job = Skip | Record(Int) | Other
external Print { send spool(n: Int,timeout: Duration) -> Done | TimedOut | UncertainCrash }
event { Submit(Option<Job>) }
states v1 { Idle Printing terminal Finished }
machine Desk uses Print {
  init() => enter Idle
  state Idle {
    on Submit(q) => {
      if let Some(job) = q {
        if let Record(n) = job {
          send Print.spool(if n == 7231 { 1 } else { 0 },timeout:1s)
        }
      }
      enter Printing
    }
  }
  state Printing {
    ignore Submit
    on Print.spool::{Done | TimedOut | UncertainCrash} => enter Finished
  }
}`;
  const a = setup(t,src), b = setup(t,src.replace("{ 1 }","{ 2 }"));
  const rule = a.proof.prerequisites.find(r=>r.target==="Print.spool");
  const marker = rule.facts.find(f=>f.a==="input.#Some.#is_Record" && f.b===true);
  assert.ok(marker);
  assert.ok(inspectFact({input:{tag:"None"}},marker));
  const dormant = {"input.#Some.#as_Record":7231,"input.#Some.#is_Record":true,"input.#isSome":false};
  assert.deepEqual(substitute(undefined,dormant,["input"]),{tag:"None"});
  assert.match(a.lines,/Submit.Some is Record/);
  const change = await compare(a,b);
  assert.deepEqual(change.inputs[1].event.payload,{tag:"Some",value:{tag:"Record",value:7231}});
  assert.deepEqual([change.before,change.after],[1,2]);
  const plan = inductionPlan(gamma,a.file), h = plan.handlers[1];
  const bits = Object.entries(h.vars).filter(([k])=>k.includes(".#is_")).map(([,v])=>v);
  // Inactive inner tags may all be false. A present value must have
  // exactly one tag, including a constructor whose payload was omitted.
  const present = h.vars["input.#isSome"];
  const query = "(assert "+h.domain+")\n(assert (not (or "+bits.join(" ")+")))\n(check-sat)\n";
  assert.deepEqual(solve(plan.smt+query+"(assert "+present+")\n(check-sat)\n"),["sat","unsat"]);
  assert.deepEqual(solve(plan.smt+"(assert (and "+h.domain+" "+present+" "+bits.join(" ")+"))\n(check-sat)\n"),["unsat"]);
});

test("paired replay compares a selected payload in either an outgoing request or a terminal result",async t=>{
  const schema = `module Notices
version 1
type Notice = Closed | Opened(Int) | Unknown(String)
type Response = Notice
fn choose(id: Int) -> Response { if id == 91371 { Opened(9) } else { Closed } }
event { Read(Int) }
`;
  const terminal = schema+`states v1 { Idle terminal Done(Response) }
machine Notices {
  init() => enter Idle
  state Idle { on Read(n) => enter Done(choose(n)) }
}`;
  const sent = schema+`external Desk { send post(reply: Response, timeout: Duration) -> Ack | TimedOut | UncertainCrash }
states v1 { Idle Posting terminal Done }
machine Notices uses Desk {
  init() => enter Idle
  state Idle { on Read(n) => { send Desk.post(choose(n),timeout:1s) enter Posting } }
  state Posting { ignore Read on Desk.post::{Ack | TimedOut | UncertainCrash} => enter Done }
}`;
  for (const [source,path] of [[terminal,"result.value.value"],[sent,"requests[0].payload.reply.value"]]) {
    const a = setup(t,source), b = setup(t,source.replace("Opened(9)","Opened(8)"));
    const change = await compare(a,b);
    assert.deepEqual(change.inputs[1].event,{kind:"Read",payload:91371});
    assert.deepEqual([change.path,change.before,change.after],[path,9,8]);
  }
});

test("a stored or supplied packet drives one of four named arms", async t => {
  const {file} = setup(t,`module Oracle
version 1
type Never = Int where self > 0 && self < 0
type Packet = Pending | Item(Int) | Later(Option<Result<Int,Int>>) | Impossible(Never)
fn choose(first: Packet, second: Packet, prior: Bool) -> Packet {
  let selected = if prior { first } else { second }
  match selected {
    Pending => Pending
    Item(n) => if n == 0 { Later(None) } else { Item(n) }
    Later(x) => match x {
      None => Pending
      Some(z) => match z { Ok(n) => Later(Some(Ok(n))) Err(e) => Item(e) }
    }
    Impossible(x) => Impossible(x)
  }
}
fn score(raw: Packet) -> Int {
  match raw {
    Pending => 4
    Item(n) => 30 / n
    Later(x) => match x {
      None => 5
      Some(z) => match z { Ok(n) => n + 1 Err(e) => e - 1 }
    }
    Impossible(z) => 1 / z
  }
}
event { Update { right: Packet, prior: Bool } }
states v1 { Open(Packet) terminal Done(Int) }
machine Oracle {
  init(first: Packet) => enter Open(first)
  state Open(left) {
    on Update(r) => enter Done(score(choose(left,r.right,r.prior)))
  }
}`);
  const plan = inductionPlan(gamma,file), h = plan.handlers[1];
  const {bindings:{oracleMachine:machine}} = await compile(gamma,file);
  const db = store(t), maximum = Number.MAX_SAFE_INTEGER;
  const unit = tag => ({tag}), arm = (tag,value) => ({tag,value});
  const later = (tag,n) => arm("Later",arm("Some",arm(tag,n)));
  const packets = [unit("Pending"),arm("Later",unit("None")),
    ...[-maximum,-31,-1,0,1,31,maximum].flatMap(n => [arm("Item",n),later("Ok",n),later("Err",n)])];

  // Evaluate the combined behavior directly. A returned null means
  // arithmetic failure. Use integer division independent of Gamma.
  function expected(p) {
    if (p.tag==="Pending") return 4;
    if (p.tag==="Item") return p.value===0 ? 5 : Number(30n/BigInt(p.value));
    if (p.value.tag==="None") return 4;
    const {tag,value:n} = p.value.value;
    if (tag==="Ok") return n===maximum ? null : n+1;
    return n===0 ? null : Number(30n/BigInt(n));
  }
  const slot = k => { assert.ok(h.vars[k],k); return h.vars[k]; };
  const literal = x => x<0 ? "(- "+(-x)+")" : String(x);
  const eq = (key,n) => "(= "+slot(key)+" "+literal(n)+")";
  function assume(role,v) {
    const tag = slot(role+".#is_"+v.tag);
    if (v.tag==="Pending") return [tag];
    if (v.tag==="Item") return [tag,eq(role+".#as_Item",v.value)];
    const key = role+".#as_Later";
    const some = v.value.tag==="Some", selected = [tag,eq(key+".#isSome",some)];
    if (some) {
      const a = v.value.value;
      selected.push(eq(key+".#Some.#isOk",a.tag==="Ok"),eq(key+".#Some.#"+a.tag,a.value));
    }
    return selected;
  }
  const safe = h.sites[0].safe, result = h.routes[0].updates.saved;
  assert.ok(safe && result);
  let script = plan.smt+"(assert (and "+h.domain+" "+h.valid+"))\n";
  const answers = [];
  let checks = 0, failures = 0;
  for (const first of packets) for (const right of packets) for (const prior of [false,true]) {
    const id = "id-"+(++checks), value = expected(prior ? first : right);
    db.createInstance(machine,id,{first});
    const run = () => db.dispatchEvent(machine,id,{kind:"Update",payload:{right,prior}}).state;
    if (value===null) {
      failures++;
      assert.throws(run,ArithmeticError);
      assert.deepEqual(db.getState(id).state,arm("Open",first));
    } else assert.deepEqual(run(),arm("Done",value));
    // Leave inactive payloads free. First admit each real decision,
    // then ask for a disagreement on its result or its failure.
    const inputs = [...assume("saved",first),...assume("input.right",right),eq("input.prior",prior)];
    const counter = value===null ? safe : "(or (not "+safe+") (distinct "+result+" "+literal(value)+"))";
    script += "(push 1)\n(assert (and "+inputs.join(" ")+"))\n(check-sat)\n(assert "+counter+")\n(check-sat)\n(pop 1)\n";
    answers.push("sat","unsat");
  }
  assert.equal(checks,1058);
  assert.equal(failures,92);
  assert.deepEqual(solve(script),answers);
});
