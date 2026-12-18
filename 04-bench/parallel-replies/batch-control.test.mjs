// node --test 04-bench/parallel-replies/batch-control.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const crates = readFileSync(join(import.meta.dirname,"../automatic/crates.gamma"),"utf8");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const retry = "send Desk.return_item(s.a.code, timeout: 3s)";
const simple = `module P
version 1
external Desk { send put(id: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash }
states v1 { Open terminal Done }
machine P(first: String, second: String) uses Desk {
  init() => { send Desk.put(first,timeout: 1s) send Desk.put(second,timeout: 2s) enter Open }
  state Open {
    on Desk.put::Ok => enter Done
    on Desk.put::{TimedOut | UncertainCrash} => { send Desk.put(first,timeout: 1s) stay Open }
  }
}`;
const put = "send Desk.put(first,timeout: 1s)";
const option = simple.replace("second: String","second: String, other: Option<String>");
const branch = body => simple.replace(put+" stay Open","if first == second { "+put+" stay Open } else { "+body+" }");

async function check(t,text,status="proved",batchStatus="explored") {
  const dir = mkdtempSync(join(tmpdir(),"gamma-control-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,text);
  const {digest,bindings} = await compile(gamma,file);
  const batch = await writeBatches(gamma,file,digest);
  assert.equal(batch.status,batchStatus,batch.reason);
  const result = await batchControl(gamma,file,batch);
  assert.equal(result.status,status,result.reason);
  if (status!=="proved") assert.equal(result.nodes,undefined);
  return {file,dir,batch,result,bindings};
}

test("every position and unit tag obey the independent two- and three-stage queue rules",async t=>{
  for (const [text,stages,success,images,edges] of [
    [returns,["First","Second","Clear"],"Filed",7,24],
    [crates,["Three","Two","One","Aboard"],"Loaded",19,87],
  ]) {
    const {result:r} = await check(t,text);
    assert.deepEqual([r.concrete.projection.length,r.concrete.edges],[images,edges]);
    assert.deepEqual([r.initial.to,r.initial.entered,r.initial.sends],[stages[0],true,stages.length-1]);
    assert.deepEqual(r.idle,[]);
    assert.equal(r.nodes.length,stages.length);
    for (const [i,tag] of stages.entries()) {
      const n = stages.length-i-1, slots = Array.from({length:n},(_,j)=>j);
      const choices = slots.flatMap(slot=>[
        {slot,reply:success,entered:true,keep:[],sends:n-1,to:i+1},
        ...["TimedOut","UncertainCrash"].map(reply=>
          ({slot,reply,entered:false,keep:slots.filter(j=>j!==slot),sends:1,to:i})),
      ]);
      assert.deepEqual(r.nodes[i],{tag,pending:n,done:n===0,steps:choices});
    }
    assert.equal(r.edges,stages.length===3 ? 9 : 18);
  }
});

test("ordering, equality, saved bindings, changed closes and opaque payloads do not imply identity",async t=>{
  const swapped = returns.replace("x.code, timeout: 3s)\n    send Desk.return_item(y.code",
    "y.code, timeout: 3s)\n    send Desk.return_item(x.code");
  const equal = returns.replace("code: second","code: first");
  const changed = returns.replace("close s.a","close s.b").replace("current: s.b","current: s.a")
    .replace("send Desk.return_item(s.b.code","send Desk.return_item(s.a.code");
  const named = returns.replaceAll("return_item","store").replaceAll("Desk","Counter").replaceAll("Filed","Stored")
    .replaceAll("First","Front").replaceAll("Second","Rear").replaceAll("first","alpha");
  const {result:r} = await check(t,returns);
  for (const text of [swapped,equal,changed,returns.replace("stay First(s)","stay First { a: s.b, b: s.a }"),
    returns.replace("s.a.code, timeout",'s.a.code + "suffix", timeout')]) {
    const {result,batch} = await check(t,text);
    assert.deepEqual(result.nodes,r.nodes);
    if (text===equal) assert.equal(batch.bodies.length,1);
  }
  const {result:n} = await check(t,named);
  assert.equal(n.operation,"Counter.store");
  assert.deepEqual(n.nodes.map(v=>v.tag),["Front","Rear","Clear"]);
  assert.deepEqual(n.tags,["Stored","TimedOut","UncertainCrash"]);
});

test("every exit must agree, even behind an opaque or unreachable predicate",async t=>{
  const alternative = branch(put.replace("first","second")+" stay Open");
  const opaque = text=>text.replace("first == second",'first + "abc" == second');
  const match = option.replace(put+" stay Open","match other { Some(x) => { "+put+" stay Open } None => stay Open }");
  for (const text of [alternative,opaque(alternative),match.replace("None => stay Open","None => { "+put+" stay Open }")]) {
    const {result:r} = await check(t,text);
    assert.equal(r.handlers.filter(h=>h.routes===2).length,2);
  }
  const other = simple.replace("Open terminal","Open Other terminal").replace("state Open {","state Other {}\n  state Open {");
  const detached = other.replace("Other {}","Other { on Desk.put::Ok => if first == second { stay Other } else { enter Done } }");
  const start = simple.replace("enter Open }","if first == second { "+put+" enter Open } else { enter Open } }");
  const reduced = branch("stay Open");
  for (const text of [start,match,detached,branch(put+" enter Open"),opaque(reduced),
    reduced.replace("first == second","first == first"),other.replace("=> enter Done","=> if first == second { enter Other } else { enter Done }")]) {
    assert.match((await check(t,text,"unsupported")).result.reason,/Different control outcomes/);
  }
  const borrow = option.replace(put+" stay Open","if let Some(x) = other { "+put+" } stay Open");
  assert.match((await check(t,borrow,"unsupported")).result.reason,/Conditional/);
});

test("implicit fallback, explicit ignore and a nonterminal empty queue remain visible",async t=>{
  const inert = simple.replace("Open terminal","Open Waiting terminal").replace("enter Done","enter Waiting")
    .replace("state Open {","state Waiting {}\n  state Open {");
  const {result:r} = await check(t,inert);
  assert.deepEqual(r.idle,[1]);
  assert.deepEqual(r.handlers.filter(h=>h.kind==="implicit").map(h=>h.reply),r.tags);
  const ignored = simple.replace("on Desk.put::Ok => enter Done","ignore Desk.put::Ok");
  const {result:s} = await check(t,ignored);
  assert.equal(s.handlers.find(h=>h.reply==="Ok").kind,"ignore");
  assert.deepEqual(s.nodes[0].steps[0],{slot:0,reply:"Ok",entered:false,keep:[1],sends:0,to:1});
  assert.deepEqual(s.idle,[2]);
  assert.ok(s.nodes.every(n=>!n.done));
});

test("checks include hidden clocks, bound IDs, targeted cleanup, extra reads and emits",async t=>{
  for (const extra of ["let t = now ","let id = ","cancel 9 "]) {
    const text = branch(extra+put+" stay Open").replace("first == second","first == first");
    assert.match((await check(t,text,"unsupported","unsupported")).result.reason,/Clock, bound attempt or cancellation/);
  }
  for (const op of ["send readonly read(timeout: Duration) -> Read | TimedOut","emit log(id: String)"]) {
    const text = simple.replace("external Desk {","external Desk { "+op);
    assert.match((await check(t,text,"unsupported","unsupported")).result.reason,/one remote write/);
  }
});

test("multiple fresh starts, both timeout positions and a real stale sibling in SQLite",async t=>{
  const text = returns.replace("first: String, second: String","first: String").replace("init()","init(second: String)");
  const {bindings:{returnsMachine:m},result:r} = await check(t,text);
  for (const [first,second] of [["a","b"],["a","a"],["β",""]]) for (const slot of [0,1]) {
    let now = 0, node = 0;
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>now});
    try {
      db.createInstance(m,"i",{first,second});
      const claim = ()=>db.claimPendingOutbox("i",now,m.protocol.command);
      const deliver = (c,reply)=>db.dispatchEvent(m,"i",{kind:c.kind+"::"+reply,attemptId:c.attemptId,claimGen:c.claimGen});
      const ids = ()=>db.db.prepare("SELECT attempt_id FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id")
        .all().map(row=>row.attempt_id);
      let fresh = 3;
      function commit(c,reply) {
        const before = ids(), at = before.indexOf(c.attemptId);
        const a = r.nodes[node].steps.find(a=>a.reply===reply && a.slot===at);
        const event = deliver(c,reply);
        assert.ok(event.accepted && !event.duplicate);
        node = a.to;
        assert.deepEqual(ids(),[...a.keep.map(i=>before[i]),...Array.from({length:a.sends},()=>fresh++)]);
        assert.equal(db.getState("i").state.tag,r.nodes[node].tag);
      }
      const start = claim();
      now = 3000;
      commit(start[slot],"TimedOut");
      commit(claim()[0],"Filed");
      assert.equal(deliver(start[1-slot],"Filed").duplicate,true);
      commit(claim()[0],"Filed");
      assert.ok(r.nodes[node].done);
    } finally { db.close(); }
  }
});

test("reject stale input, label, sibling order, terminal and coverage mismatches",async t=>{
  const {file,batch} = await check(t,crates);
  for (const mutate of [
    b=>b.nodes[0].steps.pop(),b=>b.nodes[0].steps[0].entered=false,b=>b.nodes[0].steps[1].slot=1,
    b=>b.nodes[0].steps[0].reply="Other",b=>b.nodes[0].pending.reverse(),b=>b.nodes.find(n=>n.done).done=false,
    b=>b.nodes[0].steps[1].to=b.nodes[0].steps[4].to,b=>b.nodes.push(b.nodes[1]),b=>b.edges--,b=>b.tags.pop(),
  ]) {
    const bad = structuredClone(batch);
    mutate(bad);
    const result = await batchControl(gamma,file,bad);
    assert.equal(result.status,"disagreement",result.reason);
    assert.equal(result.nodes,undefined);
  }
  const p = await check(t,returns);
  assert.equal((await batchControl(gamma,p.file,batch)).status,"open");
  assert.equal((await batchControl(gamma,file,{status:"open",reason:"truncated"})).status,"open");
  p.batch.init.first = "another start";
  assert.equal((await batchControl(gamma,p.file,p.batch)).status,"disagreement");
});

test("a named calculation cannot obscure or prune an ordered reply",async t=>{
  const text=simple.replace("second: String","second: String, count: Nat")
    .replace("Ok => enter Done","Ok => { let half = count / 2 if half == 1 { enter Done } else { enter Done } }");
  const {file,batch,result}=await check(t,text);
  const plan=inductionPlan(gamma,file,batch.digest);
  const h=plan.handlers.find(x=>x.event==="Desk.put::Ok");
  assert.deepEqual(Object.values(h.names),["half"]);
  assert.equal(h.routes.length,2);
  assert.equal(result.nodes[0].steps.filter(x=>x.reply==="Ok").length,2);
  await check(t,text.replace("else { enter Done }","else { stay Open }"),"unsupported");
});

test("missing or unfamiliar projected controls cannot be explained away as ignores",async t=>{
  const {dir,file,batch} = await check(t,returns);
  // Keep the actual emitted source and its digest. Vary only the output
  // of the private projection query, as with a mismatched compiler.
  const shim = join(dir,"compiler.mjs");
  const rare = await check(t,branch("stay Open"),"unsupported");
  const observed = Number(rare.batch.init.first===rare.batch.init.second);
  for (const [edit,status,reason,subject] of [
    [`for (const h of p.handlers) if (h.routes.length===2)
       h.routes=h.routes.filter(r=>r.sends.length===${observed})`,"disagreement",/coverage/,rare],
    ["p.handlers.splice(1,1)","disagreement",/coverage/],
    ["p.states.pop()","open",/Incomplete state/],
    ["p.gaps.push('Unknown projection')","unsupported",/projection gap/],
    ["delete p.handlers[0].names","open",/names/],
    ["p.handlers[0].names=[]","open",/names/],
    ["p.handlers[0].names={t1:{cancel:true}}","open",/names/],
    ["p.handlers[0].names={route:'clock'}","open",/names/],
    ["p.handlers[0].openGuard=false","open",/openGuard/],
    ["p.handlers[0].openGuard={cancel:true}","open",/openGuard/],

    ["p.handlers[0].newEffects=[]","open",/newEffects/],
    ["p.handlers[0].routes[0].newEffects=[]","open",/newEffects/],
    ["p.handlers[0].routes[0].sends.push(p.handlers[0].routes[0].sends[0])","disagreement",/coverage/],
  ]) {
    writeFileSync(shim,`#!/usr/bin/env node
import { execFileSync } from "node:child_process";
const args=process.argv.slice(2), out=execFileSync(${JSON.stringify(gamma)},args);
if (args[0]==="__induction-plan") {
  const p=JSON.parse(out);
  ${edit};
  process.stdout.write(JSON.stringify(p));
} else process.stdout.write(out);
`,{mode:0o755});
    const r = await batchControl(shim,subject?.file ?? file,subject?.batch ?? batch);
    if (subject) {
      const broken = await writeBatches(shim,subject.file,subject.batch.digest);
      assert.equal(broken.status,"disagreement");
      assert.match(broken.reason,/coverage/);
    }
    assert.equal(r.status,status,r.reason);
    assert.match(r.reason,reason);
    assert.equal(r.nodes,undefined);
  }
});

test("re-entry to the same state retires siblings, and the alphabet includes every ordinary answer",async t=>{
  const {result:r} = await check(t,simple.replace("stay Open","enter Open"));
  const timeout = r.nodes[0].steps.find(e=>e.reply==="TimedOut");
  assert.equal(timeout.entered,true);
  assert.deepEqual(timeout.keep,[]);
  assert.deepEqual([r.nodes[timeout.to].tag,r.nodes[timeout.to].pending],["Open",1]);
  const text = simple.replace("Ok | TimedOut | UncertainCrash","TimedOut | Miss | Ok | UncertainCrash")
    .replace("::Ok =>","::{Ok | Miss} =>")
    .replace("enter Open }",put+" "+put+" enter Open }");
  const {result:s} = await check(t,text);
  assert.deepEqual(s.tags,["TimedOut","Miss","Ok","UncertainCrash"]);
  assert.equal(s.edges,16);
  assert.equal(s.nodes[0].steps.filter(e=>e.reply==="Miss" && s.nodes[e.to].done).length,4);
});

test("a later entry can raise the live limit above the initial count",async t=>{
  const larger = simple.replace(put+" stay Open",Array(3).fill(put).join(" ")+" enter Open");
  const {result:r} = await check(t,larger);
  assert.deepEqual([r.initial.sends,r.maxPending],[2,3]);
  const first = r.nodes[0].steps.find(s=>s.reply==="TimedOut");
  assert.deepEqual(first.keep,[]);
  assert.equal(r.nodes[first.to].pending,3);
});

test("a proved conditional shape can include inputs that fail during creation",async t=>{
  const text = simple.replace("enter Open }",'if first == "fail" { let bad = 1 / 0 enter Open } else { enter Open } }');
  const {bindings:{pMachine:m},result:r} = await check(t,text);
  assert.equal(r.initial.routes,2);
  assert.match(r.scope,/successful fresh launch/);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    assert.throws(()=>db.createInstance(m,"i",{first:"fail",second:"b"}),/division by zero/);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n,0);
  } finally { db.close(); }
});
