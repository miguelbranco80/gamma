import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runTlc, tlcSummary } from "../../compiler/tlc.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const crates = readFileSync(join(import.meta.dirname,"crates.gamma"),"utf8");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
function fixture(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-writes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,text);
  return {dir,file};
}
async function check(t,text,status="explored") {
  const {file} = fixture(t,text);
  const {digest} = await compile(gamma,file);
  const result = await writeBatches(gamma,file,digest);
  assert.equal(result.status,status,result.reason);
  if (status!=="explored") assert.equal(result.nodes ?? result.pair,undefined);
  return result;
}

// A separate model for the three-crate program. Neither its next-state
// function nor its initial state comes from the compiler. Compare the
// entire set of labelled choices at each state, including self-loops.
function compare(t,{nodes,edges,bodies}) {
  const colors = ["amber","blue","coral"];
  assert.deepEqual(bodies,colors.map(stamp=>({stamp})));
  const tuple = xs => "<<"+xs.join(",")+">>";
  const set = xs => "{"+xs.join(",")+"}";
  const image = node => {
    const n = ["Aboard","One","Two","Three"].indexOf(node.state.tag);
    assert.equal(node.done,n===0);
    const labels = colors.slice(0,n).map(mark=>({mark}));
    const value = n===1 ? labels[0] : Object.fromEntries(labels.map((v,i)=>[["x","y","z"][i],v]));
    assert.deepEqual(node.state.value,n ? value : undefined);
    const queue = node.pending.map(c=>{
      const index = colors.indexOf(c.payload.stamp)+1;
      assert.deepEqual(c,{kind:"Dock.load",payload:{stamp:colors[index-1]},readonly:false,timeoutMs:1000*index});
      return index;
    });
    return tuple([n,tuple(queue),set(node.answered.map(i=>i+1))]);
  };
  const rows = nodes.map(n=>tuple([image(n),set(n.steps.map(e=>
    tuple([e.slot+1,JSON.stringify(e.reply),e.entered?"TRUE":"FALSE",image(nodes[e.to])])))]));
  assert.equal(nodes.reduce((n,s)=>n+s.steps.length,0),edges);
  const module = String.raw`-------------------- MODULE Crates --------------------
EXTENDS Naturals, Sequences
VARIABLE current
Batch(n) == SubSeq(<<1,2,3>>,1,n)
Init == current = <<3,Batch(3),{}>>
Without(q,i) == SubSeq(q,1,i-1) \o SubSeq(q,i+1,Len(q))
Follow(i,tag) ==
  LET n == current[1] q == current[2] seen == current[3]
  IN IF tag = "Loaded"
     THEN <<n-1,Batch(n-1),seen \cup {q[i]}>>
     ELSE <<n,Append(Without(q,i),n),seen>>
Moves == { <<i,tag,tag="Loaded",Follow(i,tag)>> :
            i \in DOMAIN current[2], tag \in {"Loaded","TimedOut","UncertainCrash"} }
Next == \E action \in Moves : current' = action[4]
Agrees == <<current,Moves>> \in ${set(rows)}
=======================================================`;
  const {dir} = fixture(t,crates);
  writeFileSync(join(dir,"Crates.tla"),module);
  writeFileSync(join(dir,"Crates.cfg"),"INIT Init\nNEXT Next\nCHECK_DEADLOCK FALSE\nINVARIANT Agrees\n");
  const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname,"../../tools/tla2tools.jar"));
  const run = runTlc(["-XX:+UseParallelGC","-Xmx512m","-cp",jar,"tlc2.TLC","-workers","1",
    "-fp","0","-seed","1","-cleanup","Crates.tla"],{cwd:dir,encoding:"utf8",timeout:60000});
  assert.ifError(run.error);
  const log = run.stdout+run.stderr;
  const result = tlcSummary(log,run.status);
  if (!result.success) assert.match(log,/Error: Invariant Agrees is violated/,log.slice(-1600));
  else assert.equal(result.states,nodes.length);
  return result.success;
}

test("three distinct bodies, arbitrary stays and two more entry batches agree with TLC",async t=>{
  const result = await check(t,crates);
  assert.deepEqual([result.nodes.length,result.edges],[19,87]);
  assert.ok(compare(t,result));
  const bad = structuredClone(result);
  const [a,b] = bad.nodes[0].steps.filter(e=>e.reply==="TimedOut");
  a.to = b.to; // same count and target state, different surviving payload
  assert.equal(compare(t,bad),false);
  const [all,partial] = result.pair;
  assert.deepEqual(all.views,partial.views);
  assert.deepEqual(all.answers.map(a=>a.event.attemptId),[3,5,6]);
  assert.deepEqual(partial.answers.map(a=>a.event.attemptId),[1,5,6]);
  assert.deepEqual(partial.answers.map(a=>a.cancelled),[[2,3],[4],[]]);
  assert.deepEqual(partial.answers.map(a=>a.body.stamp),["amber","blue","amber"]);
  assert.deepEqual(partial.answers.map(a=>a.closes[0].handle.mark),["coral","blue","amber"]);
});

test("the same local answer can follow two acknowledgements of the second body",async t=>{
  const result = await check(t,returns);
  assert.deepEqual([result.nodes.length,result.edges],[7,24]);
  const [first,second] = result.bodies;
  const retries = result.nodes[0].steps.filter(e=>e.reply==="TimedOut");
  assert.deepEqual(retries.map(e=>result.nodes[e.to].pending.map(c=>c.payload)),[[second,first],[first,first]]);
  assert.deepEqual(result.nodes.filter(n=>n.done).map(n=>n.answered),[[0,1],[1]]);
  assert.deepEqual(result.pair.map(p=>p.views.v1),["All clear","All clear"]);
  assert.deepEqual(result.pair.map(p=>p.answers.map(a=>a.event.attemptId)),[[1,3],[2,3]]);
  assert.deepEqual(result.pair[1].answers.map(a=>a.body),[second,second]);
  assert.deepEqual(result.pair[1].answers[0].closes[0].handle,first);
  assert.deepEqual(result.pair[1].answers[0].cancelled,[1]);
  assert.deepEqual(result.pair.map(p=>p.unanswered),[[],[first]]);
});

test("a timeout replaces the exact claim and leaves its sibling dispatched",async t=>{
  const {file} = fixture(t,returns);
  const m = (await compile(gamma,file)).bindings.returnsMachine;
  for (const id of [1,2]) {
    let now = 0;
    const store = new SqliteGammaStore({dbPath:":memory:",bootId:"batch",nowMs:()=>now});
    t.after(()=>store.close());
    store.createInstance(m,"desk",{first:"A",second:"B"});
    const calls = store.claimPendingOutbox("desk",now,m.protocol.command);
    now = 3000;
    const timeout = {kind:"Desk.return_item::TimedOut",attemptId:id,claimGen:1};
    assert.ok(store.dispatchEvent(m,"desk",timeout).accepted);
    assert.ok(store.dispatchEvent(m,"desk",timeout).duplicate);
    assert.ok(store.ownsClaim(calls[2-id]));
    const rows = store.db.prepare("SELECT * FROM outbox WHERE status!='Settled' ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r=>[r.attempt_id,r.status,r.claim_gen,JSON.parse(r.payload_json).code]),[
      [3-id,"Dispatched",1,id===1?"B":"A"],[3,"Pending",0,"A"]]);
  }
});

test("an ordinary emit exposes the closed label beside a simulated recipient ledger",async t=>{
  const code = crates.replace("external Dock {","external Dock { emit audit(label: String)")
    .replace(/close ([a-z.]+)/g,"emit Dock.audit($1.mark) close $1");
  const {file} = fixture(t,code);
  const m = (await compile(gamma,file)).bindings.cratesMachine;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(m,"i",{});
  const filed = new Set(), closed = [];
  const deliver = ({attemptId,claimGen})=>db.dispatchEvent(m,"i",{kind:"Dock.load::Loaded",attemptId,claimGen});
  for (const id of [1,5,6]) {
    const claims = db.claimPendingOutbox("i",0,m.protocol.command);
    const claim = claims.find(c=>c.attemptId===id);
    filed.add(claim.payload.stamp);
    assert.equal(deliver({...claim,claimGen:2}).duplicate,true);
    const step = deliver(claim);
    assert.ok(step.accepted && !step.duplicate);
    closed.push(step.emits[0].payload.label);
    for (const sibling of claims.filter(c=>c!==claim)) assert.equal(deliver(sibling).duplicate,true);
  }
  assert.deepEqual([...filed],["amber","blue"]);
  assert.deepEqual(closed,["coral","blue","amber"]);
  assert.equal(db.getState("i").state.tag,"Aboard");
});

const drain = `module Load
version 1
external Dock { send load(stamp: String, timeout: Duration) -> Loaded | TimedOut | UncertainCrash }
states v1 { Waiting(Int) terminal Done }
machine Load uses Dock {
  init() => {
    send Dock.load("x", timeout: 1s)
    send Dock.load("y", timeout: 2s)
    enter Waiting(0)
  }
  state Waiting(n) {
    on Dock.load::Loaded => if n == 0 { stay Waiting(1) } else { enter Done }
    on Dock.load::{TimedOut | UncertainCrash} => { stay Waiting(n) }
  }
}`;

test("draining in either order and equal bodies at different timeouts do not supply a pair",async t=>{
  const result = await check(t,drain);
  assert.equal(result.pair,undefined);
  const root = result.nodes[0];
  assert.deepEqual(root.steps.filter(e=>e.reply==="Loaded").map(e=>result.nodes[e.to].pending[0].payload.stamp),["y","x"]);
  assert.deepEqual(result.nodes.filter(n=>n.done).map(n=>n.answered),[[0,1]]);
  const equal = await check(t,drain.replace('"y"','"x"'));
  assert.equal(equal.pair,undefined);
  assert.deepEqual(equal.bodies,[{stamp:"x"}]);
  assert.deepEqual(equal.nodes[0].pending.map(c=>c.timeoutMs),[1000,2000]);
  const ignored = await check(t,drain.replace(/on Dock.load::Loaded => if.*\n/,"ignore Dock.load::Loaded\n"));
  assert.ok(ignored.nodes.some(n=>!n.done && !n.pending.length && n.answered.length===2));
  assert.equal(ignored.pair,undefined);
});

test("unsupported transport, data and runtime features keep the inspection narrow",async t=>{
  const next = 'send Dock.load("z", timeout: 3s) ';
  const stay = body=>drain.replace("stay Waiting(n)",body+"stay Waiting(n)");
  const keyed = `module Held
version 1
linear type Job { id: String }
external API { send put(id: String, timeout: Duration) -> Accepted closes Job(id) | TimedOut | UncertainCrash }
states v1 { Waiting(Job) terminal Done }
machine Held(id: String) uses API {
  init() => {
    send API.put(id, timeout: 1s)
    send API.put(id, timeout: 1s)
    enter Waiting(Job { id: id })
  }
  state Waiting(j) {
    on API.put::Accepted => { close j enter Done }
    on API.put::{TimedOut | UncertainCrash} => stay Waiting(j)
  }
}`;
  const cases = [
    [drain.replace("send load","send readonly load").replaceAll(" | UncertainCrash",""),/one remote write/],
    [drain.replace("-> Loaded","-> Loaded(String)").replace("::Loaded =>","::Loaded(x) =>"),/unit answers/],
    [drain.replace("timeout: Duration","timeout: Duration, safe_until: Instant").replaceAll(" | UncertainCrash"," | UncertainCrash | Expired")
      .replaceAll(/timeout: (\ds)\)/g,"timeout: $1, safe_until: now + 2s)"),/cutoff/],
    [drain.replace("Waiting(n) {","Waiting(n) after 1s => Bell { ignore Bell"),/timer/],
    [drain.replace("states v1","event { Stop }\nstates v1").replace("Waiting(n) {","Waiting(n) { on Stop => enter Done"),/Caller/],
    [drain+"\ncontract { enforce filter on Dock.load::Loaded(stamp) => stamp == \"x\" }",/executable rule/],
    [stay("cancel 9 "),/cancel by ID/],
    [stay("let t = now "),/read time/],
    [stay("let id = "+next),/bind an attempt/],
    [stay(next+next),/one replacement/],
    [keyed,/keyed reply/],
  ];
  for (const [text,reason] of cases) assert.match((await check(t,text,"unsupported")).reason,reason);
  const writer = resolve(import.meta.dirname,"../exp4-payments/writer.gamma");
  const {digest} = await compile(gamma,writer);
  const noPeer = await writeBatches(gamma,writer,digest);
  assert.equal(noPeer.status,"unsupported");
  assert.match(noPeer.reason,/local peer/);
});

test("a changed build or an unclosed graph cannot give a partial positive result",async t=>{
  const unbounded = drain.replace("stay Waiting(n)",'send Dock.load("z", timeout: 1s) stay Waiting(n + 1)');
  assert.match((await check(t,unbounded,"open")).reason,/budget/);
  const {file} = fixture(t,crates);
  const changed = await writeBatches(gamma,file,"different");
  assert.equal(changed.status,"open");
  assert.equal(changed.nodes,undefined);
  assert.match(changed.reason,/digest/);
});

test("changed claims, altered cancellations and a divergent close observer lose the entire pair",async t=>{
  const proto = SqliteGammaStore.prototype;
  const claim = proto.claimPendingOutbox, dispatch = proto.dispatchEvent;
  for (const alter of [c=>c.payload.stamp="swapped",c=>c.claimGen++,c=>c.attemptId+=3]) {
    const mock = t.mock.method(proto,"claimPendingOutbox",function(...args) {
      const rows = claim.call(this,...args);
      if (rows[2]) alter(rows[2]);
      return rows;
    });
    const broken = await check(t,crates,"open");
    assert.match(broken.reason,/claim|request/i);
    mock.mock.restore();
  }
  for (const onlyObserved of [false,true]) {
    const mock = t.mock.method(proto,"dispatchEvent",function(machine,id,event) {
      const result = dispatch.call(this,machine,id,event);
      if (result.accepted && !result.duplicate && event.attemptId===1) {
        if (!onlyObserved) this.db.exec("UPDATE outbox SET status='Settled' WHERE status='Cancelled'");
        else if (machine.step.toString().includes("$releases.push"))
          this.db.exec("UPDATE outbox SET boot_id='other' WHERE status='Cancelled'");
      }
      return result;
    });
    const broken = await check(t,crates,"open");
    assert.match(broken.reason,onlyObserved ? /observer changed/ : /cancellation/);
    mock.mock.restore();
  }
});

test("default verification and declared contracts still refuse overlapping writes",t=>{
  const {file} = fixture(t,crates+"\ncontract { invariant bound: always (sent(Dock.load) <= 3) }");
  function run(exit,...args) {
    const result = spawnSync(gamma,args,{encoding:"utf8",timeout:90000});
    assert.ifError(result.error);
    assert.equal(result.status,exit,result.stderr+result.stdout.slice(-500));
    return result.stdout;
  }
  for (const flags of [[],["--automatic"]]) {
    const model = JSON.parse(run(1,"verify",file,...flags,"--json"));
    assert.equal(model.status,"unverified");
    assert.equal(model.distinctStates,null);
    assert.ok(model.diagnostics.some(d=>d.code==="E0804"));
  }
  const {status,evidence} = JSON.parse(run(2,"review",file,"--json"));
  assert.equal(status,"unverified");
  assert.equal(evidence.current.status,"unverified");
  assert.equal(evidence.currentContract.status,"unverified");
  assert.equal(evidence.writeBatches.status,"explored");
  assert.equal(evidence.writeBatches.pair.length,2);
  const c = evidence.writeBatches.control;
  assert.equal(c.status,"proved");
  assert.deepEqual([c.initial.sends,c.maxPending,c.edges],[3,3,18]);
  const short = run(2,"review",file,"--brief");
  assert.match(short,/E0804/);
  assert.match(short,/Every successful start queues 3 writes.*At most 3/);
  assert.match(short,/Without fair service in Three, TimedOut can repeat on position 2/);
  assert.match(short,/Every fresh run reaching Aboard received Loaded for a request with stamp = "amber"/);
  assert.deepEqual(c.origins.required,[0]);
  const check = evidence.writeBatches.attempts;
  assert.equal(check.status,"checked",check.reason);
  assert.deepEqual([check.graph.states,check.graph.transitions],[112,1238]);
  assert.match(short,/Both runs reached "Loaded".*no ordinary reply committed for .*coral/);
  assert.match(short,/reply for .*amber.*closed .*coral.*line/);
  const text = run(2,"review",file);
  assert.match(text,/E0804 still applies/);
  assert.match(text,/All successful starts queue 3 writes.*At most 3/);
  assert.match(text,/Checked 4 state and queue sizes, 18 slot and reply choices/);
  assert.match(text,/Tracked request arguments across 19 snapshots and 87 reply choices/);
  assert.match(text,/TLC followed an arbitrary live attempt across 112 states and 1238 transitions/);
  assert.match(text,/Assumption .*oldest or a state entry cancels it/);
  assert.match(text,/Loaded #1 .*amber.*Loaded #5 .*blue.*Loaded #6 .*amber/);
  assert.match(text,/No ordinary reply committed for .*coral.*may already have taken effect/);
});
