// An ordinary reply after one retry is only an example. A second loss can
// restore the original answer even if every one-retry example stays the same.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkedLossAnswers,lossAnswerProof} from "../../compiler/bin/model/loss-answer-proof.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(new URL("lantern.gamma",import.meta.url),"utf8");
const unlock="Tower.unlock", light="Tower.light";
const timeout="TimedOut", crash="UncertainCrash";
const answers=["locked","inspect lock","dark","inspect lamp","lit"];

async function inspect(t,body=source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-lantern-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"lantern.gamma");
  writeFileSync(file,body);
  const {bindings,digest}=await compile(bin,file);
  const proof=await lossAnswerProof(bin,file,{currentInduction:{digest}},dir);
  assert.equal(proof?.status,"analyzed",proof?.error);
  const rows=checkedLossAnswers(proof,digest,dir);
  assert.equal(rows.length,10);
  function excluded(operation) {
    const group=rows.filter(r=>r.operation===operation);
    for (const r of group) assert.deepEqual(r.losses,[operation+"::"+timeout,operation+"::"+crash]);
    assert.deepEqual(new Set(group.map(r=>r.selector)),new Set(answers.map(literal=>({view:"v1",path:[],literal}))));
    return new Set(group.filter(r=>r.excluded).map(r=>r.selector.literal));
  }
  return {file,dir,digest,bindings,excluded,proof};
}

// Drive the public runner independently of the proposed traces and model.
// A simulated lost write leaves a real Dispatched row for the next boot.
async function run({dir,bindings:{lanternMachine,lanternViews}},replies,adapt=x=>x) {
  const dbPath=join(mkdtempSync(join(dir,"run-")),"store.db");
  const trace=[], abandoned=new Error("abandoned handoff");
  let now=0, boot=0, sent=0;
  const plan=[], expected=[];
  let op=unlock;
  for (const tag of replies) {
    if (tag==="GiveUp") {expected.push(tag); continue;}
    plan.push({op,tag});
    expected.push(op+"::"+tag);
    if (op===unlock && [timeout,crash].includes(tag)) expected.push("Retry");
    if (tag==="Granted") op=light;
  }
  function open() {
    const store=new SqliteGammaStore({dbPath,bootId:"boot-"+(++boot),nowMs:()=>now,
      onTrace:x=>trace.push(x.eventKind)});
    return createRunner(lanternMachine,store,{
      execEmit:()=>assert.fail("Unexpected emission"),
      async execSend(c) {
        const {op,tag}=plan[sent++];
        assert.deepEqual([c.kind,c.attemptId,c.claimGen,c.payload,c.timeoutMs],[op,sent,1,{code:"A"},1000]);
        if (tag===crash) throw abandoned;
        if (tag===timeout) now+=c.timeoutMs;
        return {tag:adapt(tag)};
      }
    });
  }
  let runner=open();
  try {
    runner.create("L",{code:"A"});
    for (let round=0;round<=expected.length;round++) {
      const wake=runner.wake("L");
      if (wake.kind==="Blocked") break;
      if (wake.kind==="DueAt") {
        assert.equal(wake.dueAtMs,replies.includes("GiveUp")?2000:now+2000);
        now=wake.dueAtMs;
      }
      try {await runner.pump("L");}
      catch (error) {
        if (error!==abandoned) throw error;
        runner.store.close();
        runner=open();
      }
    }
    assert.deepEqual(trace,["Init",...expected],"Unexpected committed inputs");
    assert.equal(sent,plan.length);
    runner.store.close();
    runner=open();
    const {state}=runner.getState("L");
    assert.equal(state.tag,"Finished");
    const rows=runner.store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r=>r.status),plan.map(()=>"Settled"));
    return lanternViews.v1(state);
  } finally {runner.store.close();}
}

test("a loss follows its own write through a timer, a second write and repeated stays",async t=>{
  const p=await inspect(t);
  assert.deepEqual(p.excluded(unlock),new Set(["locked"]));
  assert.deepEqual(p.excluded(light),new Set(["locked","inspect lock","dark"]));
  assert.equal(await run(p,["Denied"]),"locked");
  assert.equal(await run(p,["Granted","Denied"]),"dark");
  for (const loss of [timeout,crash]) {
    assert.equal(await run(p,[loss,"Denied"]),"inspect lock");
    assert.equal(await run(p,[loss,"Granted","Denied"]),"dark");
    assert.equal(await run(p,[loss,"Granted",loss,"Lit"]),"lit");
    assert.equal(await run(p,[loss,"Granted",loss,"Denied"]),"inspect lamp");
  }
  assert.equal(await run(p,[crash,timeout,"Granted",timeout,crash,"Denied"]),"inspect lamp");
  await assert.rejects(run(p,["Granted",timeout,"Denied"],tag=>tag==="Denied"?"Lit":tag),
    /Unexpected committed inputs/);
});

// A second launch site for the same operation. Ignoring the loss
// settles the attempt without removing the deadline set on entry.
const waiting=source.replace("  Lighting(Bool)","  Starting\n  Lighting(Bool)")
  .replace("enter Lighting(false)","enter Starting")
  .replace("Cooling | Lighting","Cooling | Starting | Lighting")
  .replace("  state Lighting(retry)",`  state Starting after 2s => GiveUp {
    on Tower.light::Lit => enter Finished("lit")
    on Tower.light::Denied => {
      send Tower.light(code, timeout: 1s)
      enter Lighting(false)
    }
    ignore Tower.light::TimedOut
    ignore Tower.light::UncertainCrash
    on GiveUp => enter Finished("dark")
  }

  state Lighting(retry)`);

for (const explicit of [false,true]) test("the timer can still report dark after "+
  (explicit?"a handler stays":"the loss is ignored"),async t=>{
  const body=explicit?waiting.replace(/ignore Tower.light::(\w+)/g,"on Tower.light::$1 => stay Starting"):waiting;
  const p=await inspect(t,body);
  assert.deepEqual(p.excluded(light),new Set(["locked","inspect lock"]));
  if (explicit) assert.equal(p.proof.ignored,undefined);
  else {
    assert.deepEqual(p.proof.ignored,[timeout,crash].map(tag=>({
      state:"Starting",event:"Tower.light::"+tag,handling:"ignore"})));
    const altered=structuredClone(p.proof);
    altered.ignored.pop();
    assert.deepEqual(checkedLossAnswers(altered,p.digest),[]);
  }
  for (const loss of [timeout,crash]) assert.equal(await run(p,["Granted",loss,"GiveUp"]),"dark");
});

test("only an ignored crash leaves the original deadline active",async t=>{
  const p=await inspect(t,waiting.replace("ignore Tower.light::TimedOut",
    'on Tower.light::TimedOut => enter Finished("inspect lamp")'));
  assert.deepEqual(p.proof.ignored,[{state:"Starting",event:"Tower.light::UncertainCrash",handling:"ignore"}]);
  assert.equal(p.excluded(light).has("dark"),false);
  assert.equal(await run(p,["Granted",crash,"GiveUp"]),"dark");
  assert.equal(await run(p,["Granted",timeout]),"inspect lamp");
});

test("a method with no loss handler still has loss questions",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-ignored-write-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"light.gamma");
  writeFileSync(file,`module Light
version 1
external Tower { send light(timeout: Duration) -> Lit | TimedOut | UncertainCrash }
states v1 { Starting terminal Done terminal Unknown }
machine Light() uses Tower {
  init() => { send Tower.light(timeout: 1s) enter Starting }
  state Starting after 2s => GiveUp {
    on Tower.light::Lit => enter Done
    ignore Tower.light::TimedOut
    ignore Tower.light::UncertainCrash
    on GiveUp => enter Unknown
  }
}
`);
  const {digest}=await compile(bin,file);
  const proof=await lossAnswerProof(bin,file,{currentInduction:{digest}},dir);
  assert.equal(proof.status,"analyzed",proof.error);
  assert.equal(proof.ignored.length,2);
  const rows=checkedLossAnswers(proof,digest,dir);
  assert.equal(rows.find(x=>x.selector.state==="Unknown").excluded,false);
  // A successful reply would need a second matching request.
  assert.equal(rows.find(x=>x.selector.state==="Done").excluded,true);
});

// Can all lamps be confirmed after a loss? A second command, a lower
// threshold, and reissuing the lost request each change the answer.
for (const [total,needed,action,canFinish] of [
  [1,1,"stay",false],
  [1,1,"retry",true],
  [2,1,"ignore",true],
  [2,1,"stay",true],
  [2,1,"enter",false],
  [2,2,"retry",true],
  [2,2,"ignore",false],
  [4,4,"stay",false],
  [4,4,"ignore",false],
  [4,3,"ignore",true],
]) test(`confirm ${needed} of ${total} after ${action}`,async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-batch-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"batch.gamma");
  const send="send Tower.light(timeout: 1s)";
  const handler=action==="ignore"?"ignore Tower.light::TimedOut\n    ignore Tower.light::UncertainCrash":
    "on Tower.light::{TimedOut | UncertainCrash} => "+
    (action==="retry"?"{ "+send+" stay Waiting(n) }":action+" Waiting(n)");
  writeFileSync(file,`module Batch
version 1
external Tower { send light(timeout: Duration) -> Lit | TimedOut | UncertainCrash }
states v1 { Waiting(Nat) terminal Done terminal Unknown }
machine Batch() uses Tower {
  init() => { ${(send+" ").repeat(total)}enter Waiting(0) }
  state Waiting(n) after 2s => GiveUp {
    on Tower.light::Lit => if n + 1 >= ${needed} { enter Done } else { stay Waiting(n + 1) }
    ${handler}
    on GiveUp => enter Unknown
  }
}
`);
  const {bindings:{batchMachine:m},digest}=await compile(bin,file);
  const proof=await lossAnswerProof(bin,file,{currentInduction:{digest}},dir);
  assert.equal(proof.status,"analyzed",proof.error);
  const rows=checkedLossAnswers(proof,digest,dir);
  assert.equal(rows.find(x=>x.selector.state==="Done").excluded,!canFinish);
  assert.equal(rows.find(x=>x.selector.state==="Unknown").excluded,false);

  // Settle one real claim before, in between or after its siblings.
  // The very same claim cannot later settle as Lit. A replacement can.
  for (const loss of [timeout,crash]) for (let before=0;before<needed;before++) {
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"batch",nowMs:()=>now});
    try {
      db.createInstance(m,"B",{});
      const claim=()=>db.claimPendingOutbox("B",now,m.protocol.command);
      const settle=({attemptId,claimGen},tag)=>db.dispatchEvent(m,"B",{kind:light+"::"+tag,attemptId,claimGen,
        ...(tag===crash&&{payload:{attemptId}})});
      const cmds=claim();
      assert.equal(cmds.length,total);
      for (const c of cmds.slice(0,before)) assert.equal(settle(c,"Lit").state.tag,"Waiting");
      assert.equal(settle(cmds[before],loss).accepted,true);
      assert.equal(settle(cmds[before],"Lit").duplicate,true);
      const fresh=claim();
      assert.equal(fresh.length,Number(action==="retry"));
      for (const c of [...cmds.slice(before+1),...fresh]) assert.equal(settle(c,"Lit").duplicate,action==="enter");
      now=2000;
      for (const {name,timerId,dueAtMs} of db.findDueTimers("B",now))
        db.dispatchEvent(m,"B",{kind:name,timerId,payload:{at:dueAtMs}});
      assert.equal(db.getState("B").state.tag,canFinish?"Done":"Unknown");
    } finally {db.close();}
  }
});
