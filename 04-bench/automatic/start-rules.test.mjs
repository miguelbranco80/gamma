import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,RefinementError,SqliteGammaStore,createRunner} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";
import {checkedStart,startRules} from "../../compiler/bin/model/start-replay.mjs";
import {startRule} from "../../compiler/bin/model/start-rule.mjs";
import {startRuleLines} from "../../compiler/bin/model/start-rule-text.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=file=>readFileSync(join(import.meta.dirname,"..",file),"utf8");
const air=read("aircheck/desk.gamma"), edits=JSON.parse(read("aircheck/edits.json"));
const caption=read("auto-holdout/field/subtitle/app.gamma");
const show=(r,digest=r.digest)=>startRuleLines({startRules:r,currentInduction:{digest}}).join("\n");

async function trial(t,source,status="proved") {
  const {dir,file}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true});
  const r=JSON.parse(JSON.stringify(await startRules(gamma,file,plan.digest,dir)));
  assert.equal(r.status,status,r.error);
  assert.equal(existsSync(join(dir,"start-rule.smt2")),status==="proved");
  if (status!=="proved") {
    assert.equal(checkedStart(r,plan.digest),undefined);
    assert.equal(r.claim,undefined);
    return {r,file};
  }
  assert.ok(checkedStart(r,plan.digest));
  const query=join(dir,r.proof.file);
  assert.equal(hash(readFileSync(query)),r.proof.digest);
  assert.deepEqual(execFileSync("z3",[query],{encoding:"utf8"}).trim().split("\n"),r.proof.expected);
  const p=await enforcedProgram(gamma,file);
  const cell=(start,now=0)=>{
    const cells=r.claim.cells.filter(c=>!c.condition || matchesCondition(c.condition,{start,now}));
    assert.equal(cells.length,1);
    return cells[0];
  };
  return {r,file,dir,plan,p,cell};
}

function store(t,p) {
  let clock=0,n=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:()=>clock});
  t.after(()=>db.close());
  const calls=[],emitted=[];
  const runner=createRunner(p.machine,db,{execSend:x=>calls.push(x),execEmit:x=>emitted.push(x)});
  return (args,now=0)=>{
    clock=now;
    const id="sample-"+(++n);
    runner.create(id,args);
    const state=runner.getState(id).state;
    const requests=db.db.prepare("SELECT * FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id);
    const timers=db.db.prepare("SELECT * FROM timers WHERE instance_id=? ORDER BY timer_id").all(id);
    assert.deepEqual(calls,[]);
    return {state,requests,timers,context:db.getContext(id),emits:emitted.splice(0)};
  };
}

function edit(id) {
  const {before,after}=edits.find(e=>e.id===id);
  return air.replace(before,after);
}

test("Aircheck distinguishes zero length, the two extra seconds, reversed polarity and an equivalent edit",async t=>{
  const fits=(length,budget)=>length>0 && budget>=length+2;
  for (const [source,oracle] of [
    [air,fits],[edit("20bce3b758c1"),fits],
    [edit("8944bf480356"),(n,b)=>n>=0 && b>=n+2],
    [edit("429610a60c2f"),(n,b)=>n>0 && b>n+2],
    [air.replace("if fits(start,", "if !fits(start,"),(n,b)=>!fits(n,b)],
  ]) {
    const {p,r,cell}=await trial(t,source);
    const create=store(t,p);
    assert.equal(r.examples.length,2);
    for (const start of [0,70,86397]) for (const length of [-1,0,1,3]) {
      const stop=start+length;
      if (stop<0) continue;
      for (const budget of [0,1,2,3,4,5,6,86400]) {
        const args={start,stop,budget,cue:"theme",producer:"dj",reel:"a",live:budget%2===0};
        const open=oracle(length,budget), expected=open ? "Open" : "Rejected";
        const c=cell(args,508), {state,requests,timers}=create(args,508);
        assert.equal(c.to,expected);
        assert.equal(c.terminal,!open);
        assert.equal(state.tag,expected);
        assert.equal(p.views.v1(state),open ? "Needs a DJ" : "Doesn't fit");
        assert.equal(requests.length+timers.length,0);
      }
    }
    assert.throws(()=>create({...r.examples[0].input.init,start:86401},508),RefinementError);
  }
});

test("the final query covers the exact route, even if two starts reach the same tag",async t=>{
  const source="module Ink\nversion 1\nstates v1 { terminal Done(Int) }\n"+
    "machine Ink { init(n: Int) => if n>0 { enter Done(1) } else { enter Done(2) } }";
  const {r,p,plan,cell}=await trial(t,source);
  const create=store(t,p);
  for (const n of [-3,0,1]) {
    const expected=n>0 ? 1 : 2;
    assert.equal(create({n}).state.value,expected);
    assert.equal(cell({n}).values[0].value.literal,expected);
  }
  const {h}=startRule(plan,p);
  for (const mutate of [xs=>xs[0].values[0].value.literal=10,xs=>xs.pop(),xs=>xs[0].index=xs[1].index]) {
    const altered=structuredClone(r.claim.cells);
    mutate(altered);
    assert.throws(()=>proveCases(plan,h,altered));
  }
});

test("parallel caption reads keep both lane payloads, their order and their own deadline",async t=>{
  for (const flip of [false,true]) {
    const source=flip ? caption.replace(".french(cut, french,", ".french(cut, english,") : caption;
    const {p,cell}=await trial(t,source), create=store(t,p);
    for (const french of ["en","fr"]) {
      const args={cut:"news",english:"en",french};
      const c=cell(args,42),{state,requests,timers}=create(args,42);
      assert.equal(c.to,state.tag);
      assert.equal(c.requests.length,requests.length);
      if (french==="en") {
        assert.equal(state.tag,"Held");
        assert.equal(requests.length+timers.length,0);
        continue;
      }
      assert.deepEqual(state,{tag:"Checking",value:{deadline:12042,other:{tag:"None"}}});
      assert.deepEqual(timers.map(t=>[t.name,t.due_at_ms]),[["Cutoff",12042]]);
      assert.deepEqual(c.arm,{event:"Cutoff",delayMs:12000});
      assert.equal(requests.length,2);
      for (const [i,row] of requests.entries()) {
        const lane=i ? "french" : "english";
        const file=i && !flip ? "fr" : "en", q=c.requests[i];
        assert.equal(q.queue.operation,"Catalog.locate."+lane);
        assert.equal(row.kind,q.queue.operation);
        assert.equal(row.timeout_ms,8000);
        assert.deepEqual(JSON.parse(row.payload_json),{cut:"news",file});
        const given=Object.fromEntries(q.values.map(f=>[f.field,valueAt(f.value,{start:args,now:42})]));
        assert.deepEqual(given,{"sent.cut":"news","sent.file":file,timeout:8000});
      }
    }
  }
});

test("Supply rejects the same endpoint or a reversed quantity interval before the first read",async t=>{
  const {p,cell}=await trial(t,read("auto-holdout/supply/app.gamma"));
  const create=store(t,p);
  for (const destination of ["a","b"]) for (const maximum of [2,3,4]) {
    const order={origin:"a",destination,minimum:3,maximum};
    const args={transfer:"tx",order}, c=cell(args), {state,requests}=create(args);
    const reject=destination==="a" || maximum<3;
    assert.equal(c.to,reject ? "Stopped" : "Counting");
    assert.equal(state.tag,c.to);
    assert.equal(requests.length,reject ? 0 : 1);
    if (reject) {
      assert.equal(state.value,"invalid order");
      assert.equal(c.values[0].value.literal,"invalid order");
    } else {
      assert.equal(c.requests[0].queue.operation,"Pool.stock");
      assert.equal(requests[0].kind,"Pool.stock");
      assert.deepEqual(JSON.parse(requests[0].payload_json),{depot:"a"});
    }
  }
});

test("the scheduler can cross the largest representable cutoff with an optional init-only duration",async t=>{
  const {r,p,cell}=await trial(t,read("exp1-scheduler/scheduler.gamma"));
  const create=store(t,p);
  const rejected=r.examples.find(e=>e.state.tag==="TimedOut");
  assert.ok(rejected.input.atMs>0);
  assert.deepEqual(rejected.requests,[]);
  for (const safeWindowMs of [{tag:"None"},{tag:"Some",value:60000}]) for (const extra of [0,1]) {
    const now=Number.MAX_SAFE_INTEGER-(safeWindowMs.value??3600000)+extra;
    const args={taskId:"one",childId:"two",safeWindowMs};
    const c=cell(args,now), {state,context,requests,emits,timers}=create(args,now);
    assert.equal(c.to,extra ? "TimedOut" : "Running");
    assert.equal(state.tag,c.to);
    assert.deepEqual(context,{taskId:"one"});
    if (extra) {
      assert.equal(requests.length+emits.length+timers.length,0);
      assert.equal(state.value,"window_out_of_range");
    } else {
      const saved=c.values.find(v=>v.field==="saved.safe_until_ms").value;
      const sent=c.requests[0].values.find(v=>v.field==="safeUntil").value;
      assert.deepEqual(c.unknown,[]);
      assert.deepEqual(c.requests[0].unknown,[]);
      assert.ok(saved.formula);
      assert.deepEqual(sent,saved);
      assert.equal(valueAt(saved,{start:args,now}),Number.MAX_SAFE_INTEGER);
      assert.equal(valueAt(sent,{start:args,now:now+1}),undefined);
      assert.equal(state.value.safeUntilMs,Number.MAX_SAFE_INTEGER);
      assert.equal(requests[0].safe_until_ms,Number.MAX_SAFE_INTEGER);
      assert.deepEqual(JSON.parse(requests[0].payload_json),{taskId:"one",childId:"two"});
      assert.equal(requests[0].claim_gen,0);
      assert.equal(requests[0].status,"Pending");
      assert.deepEqual(emits,[{kind:"Host.log",payload:{event:"task_started",taskId:"one"}}]);
      assert.equal(timers[0].due_at_ms,now+30000);
    }
  }
});

const gate=`module Gate
version 1
external Sign {
  send turn(lane: Int, timeout: Duration) -> Set | TimedOut | UncertainCrash
}
states v1 { Turning terminal Off }
machine Gate uses Sign {
  init(lane: Int) => if lane>0 {
    send Sign.turn(lane, timeout: 1s)
    enter Turning
  } else { enter Off }
  state Turning { on Sign.turn::{Set | TimedOut | UncertainCrash} => enter Off }
}
contract {
  enforce direction on Sign.turn(n) => n < 0
}`;

test("no proof if one case lacks a committed start under guards",async t=>{
  const {file,r}=await trial(t,gate,"open");
  assert.match(r.error,/Missing committed SQLite start/);
  assert.ok(r.gaps.includes("ContractError"));
  assert.doesNotMatch(show(r),/enter Turning/);
  const p=await enforcedProgram(gamma,file),create=store(t,p);
  assert.throws(()=>create({lane:1}),ContractError);
  assert.equal(create({lane:0}).state.tag,"Off");
  const fixed=await trial(t,gate.replace("n < 0","n > 0"));
  assert.equal(fixed.r.claim.boundary.guarded,true);
  assert.equal(fixed.r.examples.length,2);
});

for (const [table,sql] of [
  ["second request","UPDATE outbox SET payload_json='{}' WHERE attempt_id=2"],
  ["alarm","UPDATE timers SET due_at_ms=due_at_ms+1"],
  ["context","UPDATE envelopes SET context_json='{}' WHERE id='sample'"],
]) test("reject a SQLite start with altered "+table,async t=>{
  const proto=SqliteGammaStore.prototype, original=proto.createInstance;
  let hit=false;
  t.mock.method(proto,"createInstance",function(...args) {
    const ack=original.apply(this,args);
    if (ack.state.tag==="Checking") {this.db.exec(sql);hit=true;}
    return ack;
  });
  const {r}=await trial(t,caption,"disagreement");
  assert.equal(hit,true);
  assert.equal(show(r),"");
});

test("a failing calculation cannot witness an exit, and a missing projection cannot prove a whole value",async t=>{
  const trap="module Trap\nversion 1\nstates v1 { terminal Done(Int) }\n"+
    "machine Trap { init(n: Int) => if n==0 { enter Done(10 / n) } else { enter Done(1) } }";
  const {r}=await trial(t,trap,"open");
  assert.ok(r.gaps.includes("ArithmeticError"));
  const parcel="module Parcel\nversion 1\ntype Box { label: String, items: List<Int> }\n"+
    "states v1 { terminal Packed(Box) terminal Empty }\n"+
    "machine Parcel { init(b: Box, pack: Bool) => if pack { enter Packed(b) } else { enter Empty } }";
  const {p,cell}=await trial(t,parcel);
  const args={b:{label:"stamp",items:[2,3]},pack:true};
  const packed=cell(args);
  assert.equal(packed.to,"Packed");
  assert.deepEqual(packed.unknown,["saved.items"]);
  assert.equal(packed.values[0].value.key,"start.b.label");
  assert.deepEqual(store(t,p)(args).state.value,args.b);
});

test("single-file review binds the archived rule and SQLite replay to this build",t=>{
  const {file,dir}=fixture(t,air);
  const cli=invoke(dir,gamma,["review",file,"--out","review"]);
  assert.equal(cli.status,0,cli.stderr+cli.stdout);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"review/report.json")));
  const r=e.startRules;
  assert.ok(checkedStart(r,e.currentExecutions.program.digest));
  assert.equal(hash(readFileSync(join(dir,"review/current",r.proof.file))),r.proof.digest);
  assert.match(cli.stdout,/Proved initial choices for starts that commit/);
  assert.match(cli.stdout,/start.stop > start.start and \(start.stop − start.start\) \+ 2 ≤ start.budget → enter Open/);
  assert.match(cli.stdout,/Otherwise → finish in Rejected/);
  assert.equal(show(r,"stale"),"");
  for (const change of [x=>x.examples.pop(),x=>x.examples[0].state.tag="False",
    x=>x.claim.cells.reverse(),x=>x.proof.expected.pop(),x=>x.proof.digest="stale"]) {
    const altered=structuredClone(r);
    change(altered);
    assert.equal(show(altered),"");
  }
});
