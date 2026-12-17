import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {readAnswer} from "../../compiler/bin/model/read-formula.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {checkedInitial} from "../../compiler/bin/model/start-read.mjs";
import {startRules} from "../../compiler/bin/model/start-replay.mjs";
import {startRule} from "../../compiler/bin/model/start-rule.mjs";
import {startRuleLines} from "../../compiler/bin/model/start-rule-text.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const path=name=>join(import.meta.dirname,"..",name);
const read=name=>readFileSync(path(name),"utf8");
const gallery=read("gallery/packet/baseline.gamma");
const checklist=read("auto-holdout/checklist.gamma");
const labels=`module Labels
version 1
type Stamp { short_id: String, count: Int }
states v1 { terminal Ready(Option<Stamp>) }
machine Printer {
  init(name: String, quantity: Int) => {
    enter Ready(Some(Stamp { short_id: name + "-A", count: quantity + 2 }))
  }
}
view v1 -> Option<Stamp> { Ready(s) => s }
view v2 -> String { Ready(s) => match s { None => "none" Some(r) => r.short_id } }`;

async function trial(t,source,status="proved") {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true}),{digest}=plan;
  const result=await startRules(gamma,file,digest,dir,{direct:true});
  const reads=await readSafety(gamma,file,digest,dir);
  const e=JSON.parse(JSON.stringify({startRules:result,readSafety:reads,currentInduction:{digest}}));
  assert.equal(result.status,status,result.error);
  const row=checkedInitial(e,digest),text=startRuleLines(e).join("\n");
  if (status==="proved") {
    assert.ok(row);
    const file=join(dir,result.proof.file);
    assert.equal(hash(readFileSync(file)),result.proof.digest);
    const expected=Array.from({length:Math.max(1,row.cell.requests.length)},()=>["sat","unsat"]).flat();
    assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split("\n"),expected);
    assert.deepEqual(result.proof.expected,expected);
  } else {
    assert.equal(row,undefined);
    assert.equal(result.claim,undefined);
    assert.equal(existsSync(join(dir,"start-rule.smt2")),false);
    assert.doesNotMatch(text,/Proved|Queue no|Initial v1/);
  }
  return {e,file,dir,digest,plan,text,...row};
}

async function create(file,args,now) {
  const {machine,views}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"manual",nowMs:()=>now});
  try {
    store.createInstance(machine,"one",args);
    const state=store.getState("one").state;
    const requests=store.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    const timers=store.db.prepare("SELECT * FROM timers ORDER BY timer_id").all();
    return {state,requests,timers,views:Object.fromEntries(Object.entries(views).map(([k,f])=>[k,f(state)]))};
  } finally { store.close(); }
}

test("the gallery and warehouse open with a complete public record and no initial work",async t=>{
  for (const [source,to,view] of [
    [gallery,"Choosing",{status:"Choose excerpt",link:""}],
    [read("auto-holdout/fresh/warehouse/app.gamma"),"Open",{status:"Open",posted:{tag:"None"}}],
    [gallery.replace("init() => { enter Choosing }","init() => { enter Withdrawn }"),"Withdrawn",{status:"Withdrawn",link:""}],
    [gallery.replace("Choose excerpt","Select a recording"),"Choosing",{status:"Select a recording",link:""}],
  ]) {
    const {file,cell,example,reads,digest,text}=await trial(t,source);
    assert.equal(cell.to,to);
    assert.equal(cell.terminal,to==="Withdrawn");
    assert.deepEqual(example.state,{tag:to});
    assert.deepEqual([cell.requests,example.requests,example.timers],[[],[],[]]);
    assert.deepEqual(example.views,{v1:view});
    assert.deepEqual(reads.map(r=>readAnswer(r.formula,{})),[view]);
    assert.ok(text.includes("Initial v1 = "+reads[0].text));
    assert.match(text,/Arm no timer\. Queue no request/);
    assert.equal(await startRules(gamma,file,digest),undefined);
  }
});

test("construct a complete Some from two independent start fields, then read through its selected arm",async t=>{
  const {file,plan,cell,reads,text}=await trial(t,labels);
  assert.deepEqual(cell.unknown,[]);
  assert.deepEqual(reads.map(r=>r.text),[
    'Some({ count = start.quantity + 2, shortId = start.name + "-A" })','start.name + "-A"',
  ]);
  assert.match(text,/next = Some\(\{ count = start.quantity \+ 2, short_id = start.name \+ "-A"/);
  for (const name of ["","Δ","saved.shortId"]) for (const quantity of [-8,0,80]) {
    const start={name,quantity},now=27;
    const expected={tag:"Some",value:{count:quantity+2,shortId:name+"-A"}};
    const {state,views}=await create(file,start,now);
    assert.deepEqual(state,{tag:"Ready",value:expected});
    assert.deepEqual(views,{v1:expected,v2:name+"-A"});
    for (const r of reads) assert.deepEqual(readAnswer(r.formula,{},{start,now}),views[r.view]);
  }
  const {h}=startRule(plan,await enforcedProgram(gamma,file));
  for (const change of [o=>o.values.pop(),o=>o.kind="none",o=>o.values[0].value.delta++,
    o=>o.values[1].value.word[2][1]="-B"]) {
    const copy=structuredClone(cell);
    change(copy.options[0]);
    assert.throws(()=>proveCases(plan,h,[copy]));
  }
});

test("timer, saved deadline and queued cutoff keep separate equations",async t=>{
  const appointment=read("exp6-first-use/appointments/main.gamma");
  for (const delay of [2,3]) {
    const {cell,reads,file}=await trial(t,appointment.replace("after 3s","after "+delay+"s"));
    const now=470;
    const actual=await create(file,{},now);
    assert.deepEqual(cell.arm,{event:"Expired",delayMs:delay*1000});
    assert.equal(actual.timers[0].due_at_ms,now+delay*1000);
    assert.deepEqual(actual.state,{tag:"Waiting",value:3470});
    assert.deepEqual(readAnswer(reads[0].formula,{},{start:{},now}),{status:"waiting",deadline:3470,finished:false});
  }
  const {cell,file,text}=await trial(t,read("automatic/handoff/ticket.gamma"));
  assert.equal(cell.arm,undefined);
  assert.match(text,/Queue BoxOffice.hold \(write\)/);
  assert.match(text,/timeout = 3ms · safe_until = now \+ 12ms/);
  const {requests:[q],state}=await create(file,{seat:"G3"},120);
  assert.deepEqual([q.kind,q.safe_until_ms,q.timeout_ms,q.status,state.value],["BoxOffice.hold",132,3,"Pending",132]);
});

test("a named constructor requires every input leaf before it can back a whole read",async t=>{
  const source=`module Labels
version 1
type Stamp { short_id: String, count: Int }
type Status = Missing | Full(Stamp)
states v1 { terminal Ready(Status) }
machine Printer { init(label: Stamp) => enter Ready(Full(label)) }
view v1 -> Status { Ready(s) => s }
view v2 -> String { Ready(s) => match s { Missing => "none" Full(r) => r.short_id } }`;
  const {file,plan,reads}=await trial(t,source);
  assert.deepEqual(reads.map(r=>r.text),["Full(start.label)","start.label.short_id"]);
  const empty=await trial(t,source.replace("Ready(Full(label))","Ready(Missing)"));
  assert.deepEqual(empty.reads.map(r=>r.text),["Missing",'"none"']);
  const p=await enforcedProgram(gamma,file);
  delete plan.states.find(s=>s.tag==="Ready").slots["saved.#as_Full.count"];
  assert.throws(()=>startRule(plan,p),/Incomplete or ambiguous/);
});

test("two requests to the same method preserve order even if the sampled arguments match",async t=>{
  for (const second of ["permit","pass"]) {
    const {cell,file}=await trial(t,checklist.replace("exists(permit,","exists("+second+","));
    assert.deepEqual(cell.requests.map(q=>q.values.find(v=>v.field==="sent.ref").value.key),
      ["start.pass","start."+second]);
    const args={pass:"P1",permit:"Z7"};
    const {requests}=await create(file,args,71);
    assert.deepEqual(requests.map(q=>[q.attempt_id,q.kind,JSON.parse(q.payload_json),q.readonly]),
      [[1,"Catalog.exists",{ref:"P1"},1],[2,"Catalog.exists",{ref:args[second]},1]]);
  }
  const single=await trial(t,checklist.replace("send Catalog.exists(pass, timeout: 3s)",""));
  assert.equal(single.cell.requests.length,1);
  assert.equal(single.cell.requests[0].values[0].value.key,"start.permit");
});

test("a read needs a whole checked version from this build, even if its start example succeeds",async t=>{
  const source=`module Hazard
version 1
event { End }
states v1 { Ready terminal Done(Int) }
machine Hazard {
  init() => enter Ready
  state Ready { on End => enter Done(0) }
}
view v1 -> Int { Ready => 0 Done(n) => n + 1 }
view v2 -> Int { Ready => 2 Done(n) => n }`;
  const {e,digest,reads,example,text}=await trial(t,source);
  assert.deepEqual(example.views,{v1:0,v2:2});
  assert.deepEqual(reads.map(r=>r.view),["v2"]);
  assert.doesNotMatch(text,/Initial v1/);
  for (const change of [r=>r.digest="stale",r=>r.versions[1].arms.pop(),
    r=>r.versions[1].arms[0].evidence.formula.literal=3]) {
    const altered=structuredClone(e);
    change(altered.readSafety);
    assert.deepEqual(checkedInitial(altered,digest).reads,[]);
    assert.doesNotMatch(startRuleLines(altered).join("\n"),/Initial v2/);
  }
});

test("stale payloads, requests, view examples and proof metadata cannot supply a start",async t=>{
  const {e,digest,file,dir}=await trial(t,checklist);
  const archive=join(dir,"model");
  execFileSync(gamma,["verify",file,"--automatic","--out",archive]);
  const replay=startRules=>crosscheck(gamma,file,archive,undefined,undefined,undefined,undefined,
    undefined,undefined,{startRules});
  const run=await replay(e.startRules);
  assert.equal(run.status,"sampled",run.error);
  assert.equal(run.explored.startPaths.completed,1);
  assert.equal(checkedInitial(e,"stale"),undefined);
  for (const change of [r=>r.proof.expected.pop(),r=>r.proof.digest="stale",r=>r.proof.file="other.smt2",
    r=>r.claim.cells[0].requests.pop(),
    r=>r.examples[0].state.value=true,r=>r.examples[0].requests.reverse(),r=>r.examples[0].views.v1="stale"]) {
    const altered=structuredClone(e);
    change(altered.startRules);
    assert.equal(checkedInitial(altered,digest),undefined);
    assert.deepEqual(startRuleLines(altered),[]);
  }
  e.startRules.examples[0].requests.pop();
  assert.equal((await replay(e.startRules)).status,"unverified");
});

test("a task starts under its own ticket with a real Writer bound and no local call",async ()=>{
  const file=path("exp4-payments/payout.gamma"),{digest}=inductionPlan(gamma,file);
  const r=await startRules(gamma,file,digest,undefined,{direct:true});
  const safety=await readSafety(gamma,file,digest);
  const {cell,example:x,reads}=checkedInitial({startRules:r,readSafety:safety},digest);
  assert.equal(x.caller.id,x.input.init.operation);
  assert.equal(x.caller.waiting,null);
  assert.equal(x.caller.writer,inductionPlan(gamma,path("exp4-payments/writer.gamma")).digest);
  assert.deepEqual(cell.requests.map(q=>q.queue.operation),["Approvals.check"]);
  assert.deepEqual(reads.map(v=>v.view),["v1","v2"]);
  const writer=path("exp4-payments/writer.gamma");
  const w=await startRules(gamma,writer,inductionPlan(gamma,writer).digest,undefined,{direct:true,peer:file});
  assert.equal(w.status,"proved",w.error);
  assert.deepEqual(w.examples.map(x=>x.assignment.assigned.length),[1,2,2]);
  assert.equal(w.claim.assignment.caller,r.digest);
});

test("a guard veto or conditional send cannot prove unconditional creation, and missing fields remain visible",async t=>{
  const blocked=checklist+'\ncontract { enforce impossible on Catalog.exists(x) => x != x }';
  const {e}=await trial(t,blocked,"open");
  assert.ok(e.startRules.gaps.includes("ContractError"));
  const send="send Catalog.exists(permit, timeout: 3s)";
  const gated=checklist.replace("init()","init(flag: Option<Bool>)")
    .replace(send,"if let Some(allowed) = flag { "+send+" }");
  assert.match((await trial(t,gated,"open")).e.startRules.error,/conditional start effects/);
  const partial=`module Packet version 1
type Parcel { name: String, parts: List<Int> }
states v1 { terminal Packed(Parcel) }
machine Packet { init(p: Parcel) => enter Packed(p) }
view v1 -> Parcel { Packed(p) => p }`;
  const {cell,reads,text}=await trial(t,partial);
  assert.deepEqual(cell.unknown,["saved.parts"]);
  assert.deepEqual(reads,[]);
  assert.match(text,/Unresolved values · saved.parts/);
});

for (const [what,sql] of [
  ["stored payload","UPDATE envelopes SET state_json=json_set(state_json,'$.value',json('true'))"],
  ["second request","UPDATE outbox SET timeout_ms=1 WHERE attempt_id=2"],
]) test("an altered "+what+" in SQLite withdraws the entire startup proof",async t=>{
  const proto=SqliteGammaStore.prototype,original=proto.createInstance;
  let changed=0;
  t.mock.method(proto,"createInstance",function(...args) {
    const result=original.apply(this,args);
    changed+=this.db.prepare(sql).run().changes;
    return result;
  });
  await trial(t,checklist,"disagreement");
  assert.equal(changed,1);
});
