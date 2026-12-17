// Independent pump schedules, including an overlapping adapter whose
// answer can still retire the very timer that just failed to commit.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {setImmediate} from "node:timers/promises";
import {ContractError,createRunner,RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {alarmLines,blockedAlarms,checkedAlarms} from "../../compiler/bin/model/blocked-alarm.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"../exp2-payout",name+".gamma"),"utf8");
const rare=read("payout").replace('job == req + ":compliance"','job == req + ":compliance" && owner != "rare-☕"');
const window=`module Window version 1
external Register {
  send readonly scan(at: Instant, timeout: Duration) -> Done | TimedOut
  send readonly record(at: Instant, opens: Instant, timeout: Duration) -> Done | TimedOut
}
states v1 { Waiting { opens: Instant } Running terminal Complete }
machine Window(restricted: Bool) uses Register {
  init() => enter Waiting { opens: now + 91d }
  state Waiting(s) after 3s => Wake {
    on Wake => {
      send Register.scan(now, timeout: 1s)
      send Register.record(now, s.opens, timeout: 1s)
      enter Running
    }
  }
  state Running {
    on Register.scan::{Done | TimedOut} | Register.record::{Done | TimedOut} => enter Complete
  }
}
contract {
  enforce valid on Register.scan(t) => t == t
  enforce open on Register.record(t, opens) => !restricted || t == opens
}`;
const clone=x=>JSON.parse(JSON.stringify(x));
const solve=s=>execFileSync("z3",["-in","-smt2"],{input:s,encoding:"utf8"}).trim().split("\n");
const init={req:"rare-☕",amount:42};
const rejected=e=>e instanceof ContractError && /compliance_target/.test(e.message);

// No enforce rules. The two requests share a line, a method and a type.
// A failed second argument must leave the pending scan and both IDs alone.
const press=`module Press version 1
type Window = Instant where self < 7531
external Register {
  send readonly scan(at: Instant, timeout: Duration) -> Done | TimedOut
  send readonly record(at: Window, timeout: Duration) -> Done | TimedOut
}
states v1 { Waiting { began: Instant } Running terminal Complete }
machine Press uses Register {
  init() => {
    send Register.scan(now, timeout: 1s)
    enter Waiting { began: now }
  }
  state Waiting(s) after 3s => Wake {
    on Register.scan::{Done | TimedOut} => enter Complete
    on Wake => {
      send Register.record(s.began, timeout: 1s) send Register.record(now, timeout: 1s)
      enter Running
    }
  }
  state Running {
    on Register.record::{Done | TimedOut} => enter Complete
  }
}`;
const single=press.replace("self < 7531","self == 7531 || self == 0");

async function setup(t,source) {
  const {file,dir}=fixture(t,source);
  writeFileSync(join(dir,"approval.gamma"),read("approval"));
  const {machine,info:{digest}}=await enforcedProgram(gamma,file);
  const report=clone(await eventMultiple(gamma,file,digest,dir));
  return {file,dir,digest,machine,multiple:report,run:(out=dir)=>blockedAlarms(gamma,file,digest,report,out)};
}

async function audit(t,source) {
  const {run,digest,dir,machine,multiple}=await setup(t,source);
  const report=clone(await run());
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedAlarms(report,digest);
  assert.equal(rows.length,1,JSON.stringify(report.rows));
  assert.deepEqual(checkedAlarms(report,"stale"),[]);
  const [row]=rows, {proof}=row;
  const script=readFileSync(join(dir,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(solve(script),proof.expected);
  for (const edit of [r=>delete r.proof,r=>r.proof.digest="stale",r=>r.proof.expected.pop(),
    r=>r.dispatched.push({}),r=>r.retry.input.event.timerId++,r=>r.retry.input.atMs++,r=>r.refusal.inputs.pop()]) {
    const bad=clone(report);
    edit(bad.rows.find(r=>r.status===row.status));
    assert.deepEqual(checkedAlarms(bad,digest),[]);
  }
  const e={currentInduction:{digest},eventMultiple:multiple,blockedAlarms:report};
  const text=alarmLines(e).join("\n");
  assert.deepEqual(alarmLines({...e,eventMultiple:undefined}),[]);
  assert.deepEqual(alarmLines({...e,currentInduction:{digest:"other"}}),[]);
  return {machine,dir,report,row,script,text};
}

test("unclaimed checks stay behind the same alarm, even on a different boot",async t=>{
  const {machine,dir,report,row,script}=await audit(t,rare);
  assert.equal(report.rows.length,2);
  assert.equal(row.status,"blocked");
  assert.equal(row.mask,3);
  assert.deepEqual(row.pending.map(q=>q.kind),["Checks.run_budget","Checks.run_compliance"]);
  assert.deepEqual(row.proof.expected,["sat","unsat"]);
  assert.equal(row.retry.rule.name,"compliance_target");
  assert.deepEqual(row.retry.commands,row.refusal.commands);
  assert.equal(row.image,row.after);
  // Dropping enforcement on the second site removes this refusal and
  // admits an alternative on the very same saved checkpoint.
  assert.deepEqual(solve(script.replaceAll("oldAccepts_1)","true)")),["unsat","sat"]);
  const other=report.rows.find(r=>r.mask===2);
  assert.equal(other.status,"open");
  assert.match(other.reason,/recover/);
  assert.equal(other.proof,undefined);
  assert.deepEqual(other.dispatched.map(q=>q.kind),["Checks.run_compliance"]);
  let now=8;
  const sends=[],emits=[];
  for (const bootId of ["a","b"]) {
    const store=new SqliteGammaStore({dbPath:join(dir,"test.db"),bootId,nowMs:()=>now});
    try {
      const runner=createRunner(machine,store,{execEmit:e=>emits.push(e),async execSend(q){sends.push(q);}});
      if (bootId==="a") runner.create("example",init);
      for (now of bootId==="a"?[30008,30008,30009]:[90000,Number.MAX_SAFE_INTEGER]) {
        assert.deepEqual(runner.wake("example"),{kind:"RunnableNow",reason:"due_timer:CheckTimedOut"});
        await assert.rejects(runner.pump("example"),rejected);
        assert.equal(runner.getState("example").version,1);
        assert.deepEqual(store.findDueTimers("example",now).map(q=>[q.timerId,q.dueAtMs]),[[1,30008]]);
        assert.deepEqual(store.db.prepare("SELECT status FROM outbox").all().map(x=>x.status),["Pending","Pending"]);
        assert.equal(sends.length,0);
        assert.equal(emits.length,1);
      }
    } finally { store.close(); }
  }
});

test("a delayed sibling can retire the timer, a lost write recovers before the timer",async t=>{
  const {machine,dir}=await setup(t,rare);
  for (const lost of [false,true]) await race(machine,join(dir,"race-"+lost+".db"),lost);
});

async function race(machine,dbPath,lost) {
  let now=0;
  let store=new SqliteGammaStore({dbPath,bootId:"active",nowMs:()=>now});
  const reply=Promise.withResolvers();
  const runner=createRunner(machine,store,{execEmit(){},async execSend(q){
    return q.kind==="Checks.run_budget"?{tag:"Pass"}:reply.promise;
  }});
  runner.create("test",init);
  now=25000;
  const round=runner.pump("test");
  await setImmediate();
  try {
    assert.equal(runner.getState("test").state.value.budget.tag,"None");
    now=30000;
    await assert.rejects(runner.pump("test"),rejected);
    assert.equal(store.findDueTimers("test",now).length,1);
    now++;
    if (lost) {
      reply.reject(new Error("interrupted"));
      await assert.rejects(round,/interrupted/);
      store.close();
      store=new SqliteGammaStore({dbPath,bootId:"other",nowMs:()=>now});
      const seen=[];
      const reboot=createRunner({...machine,step(...args){
        seen.push(args[1].kind);
        return machine.step(...args);
      }},store,{execEmit:assert.fail,execSend:assert.fail});
      assert.equal(reboot.wake("test").reason,"abandoned_dispatched");
      await assert.rejects(reboot.pump("test"),rejected);
      assert.deepEqual(seen,["Checks.run_compliance::UncertainCrash"]);
      assert.equal(store.findDueTimers("test",now).length,1);
      return;
    }
    reply.resolve({tag:"Pass"});
    await round;
    assert.equal(runner.getState("test").state.tag,"WaitingApproval");
    assert.deepEqual(store.findDueTimers("test",now),[]);
  } finally { reply.resolve({tag:"Pass"}); await Promise.allSettled([round]); store.close(); }
}

test("one admissible millisecond beyond the prefix horizon, then move it before the alarm",async t=>{
  const late=91*86400000;
  const {row,text}=await audit(t,window);
  assert.match(text,/on retry at 7862400000 ms the same alarm committed in Running/);
  assert.match(text,/Register.scan, Register.record/);
  assert.equal(row.status,"later");
  assert.equal(row.atMs,late);
  assert.deepEqual(row.retry.input,{atMs:late,event:{kind:"Wake",timerId:1,payload:{at:3000}}});
  assert.deepEqual(row.retry.calls.map(q=>q.payload),[{at:late},{at:late,opens:late}]);
  assert.equal(row.retry.state.tag,"Running");
  assert.notEqual(row.image,row.after);
  const {row:past,script}=await audit(t,window.replace("now + 91d","now"));
  assert.equal(past.status,"blocked");
  // The model may find an earlier admission only with clock regression.
  assert.deepEqual(solve(script.replaceAll("(<= 3000 ","(<= 0 ")),["sat","sat"]);
});

for (const mode of ["skip guard","change timer","change handoff","lose commit"]) {
  test("detect a host change on the second boot · "+mode,async t=>{
    const {run}=await setup(t,window);
    const proto=SqliteGammaStore.prototype;
    const method={"skip guard":"dispatchEvent","change timer":"findDueTimers",
      "change handoff":"claimPendingOutbox","lose commit":"close"}[mode];
    const original=proto[method];
    let hits=0;
    t.mock.method(proto,method,function(...args){
      if (this.bootId!=="retry") return original.apply(this,args);
      hits++;
      if (mode==="skip guard") {
        const m=args[0];
        args[0]={...m,protocol:{...m.protocol,decision(){}}};
      }
      if (mode==="lose commit") this.db.exec("DELETE FROM outbox");
      const result=original.apply(this,args);
      if (mode==="change timer" && result[0]) result[0].dueAtMs++;
      if (mode==="change handoff" && result[1]) result[1].payload.at++;
      return result;
    });
    const result=await run();
    assert.ok(hits);
    assert.equal(result.status,"disagreement",result.error);
    assert.equal(result.rows,undefined);
  });
}

test("the time proof keeps an unguarded sibling in the same execution",async t=>{
  const mixed=window.replace("enforce valid on Register.scan(t) => t == t","");
  const {row}=await audit(t,mixed);
  assert.equal(row.status,"later");
  assert.equal(row.refusal.site,1);
  assert.equal(row.retry.calls.length,2);
});

test("a failed payload is earlier than command validation",async t=>{
  const source=window.replace("external Register {","type Future = Instant where self != 3000\nexternal Register {")
    .replace("scan(at: Instant","scan(at: Future");
  const {row,text}=await audit(t,source);
  assert.equal(row.refusal.rule.error,"RefinementError");
  assert.equal(row.refusal.commands,undefined);
  assert.deepEqual(row.refusal.allocated,[1]);
  assert.equal(row.status,"later");
  assert.deepEqual(row.retry.commands.map(c=>c.payload.at),[row.atMs,row.atMs]);
  assert.match(text,/Request 1 Register.scan failed the Future check on sent.at before command validation/);
});

// Independent schedule on a new SQLite connection for every pump. Stop a
// successful delivery at the adapters, before either answer can return.
async function pressWorker(machine,dir,times,success) {
  let now=0;
  for (const [i,tick] of times.entries()) {
    const calls=[],ids=[],trace=[],stop=new Error("handoff");
    let decisions=0;
    const store=new SqliteGammaStore({dbPath:join(dir,"press.db"),bootId:"worker-"+i,
      nowMs:()=>now,onTrace:e=>trace.push(e)});
    const rows=()=>["envelopes","timers","outbox","consumed_events","deferred_inbox","machine_owners"]
      .map(table=>store.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
    try {
      const m={...machine,step(s,e,allocate,...args) {
        assert.deepEqual(e,{kind:"Wake",timerId:1,payload:{at:3000}});
        return machine.step(s,e,()=>{const id=allocate();ids.push(id);return id;},...args);
      },protocol:{...machine.protocol,decision(...args){decisions++;return machine.protocol.decision(...args);}}};
      const run=createRunner(m,store,{execEmit:assert.fail,async execSend(c){calls.push(c);throw stop;}});
      if (!i) run.create("press",{});
      const before=rows();
      decisions=trace.length=0;
      now=tick;
      assert.equal(run.wake("press").reason,"due_timer:Wake");
      if (now===success) {
        await assert.rejects(run.pump("press"),e=>e===stop);
        assert.equal(decisions,1);
        assert.equal(trace.length,1);
        assert.equal(run.getState("press").state.tag,"Running");
        assert.deepEqual(calls.map(c=>[c.attemptId,c.payload.at]),[[2,0],[3,7531]]);
        assert.deepEqual(rows()[2].map(q=>q.status),["Cancelled","Dispatched","Dispatched"]);
      } else {
        await assert.rejects(run.pump("press"),e=>e instanceof RefinementError && e.typeName==="Window" && e.value===now);
        assert.equal(decisions,0);
        assert.deepEqual([trace,calls],[[],[]]);
        assert.equal(run.wake("press").reason,"due_timer:Wake");
        assert.deepEqual(rows(),before);
        assert.deepEqual(before[2].map(q=>q.status),["Pending"]);
      }
      assert.deepEqual(ids,[2,3]);
      assert.ok(!store.db.isTransaction);
    } finally { store.close(); }
  }
}

test("a late unguarded argument keeps the old scan pending even after a restart",async t=>{
  const {machine,dir,report,row,text,script}=await audit(t,press);
  assert.equal(row.status,"blocked");
  assert.equal(row.refusal.site,1);
  assert.equal(row.refusal.rule.value,7531);
  assert.equal(row.retry.rule.value,row.atMs);
  for (const attempt of [row.refusal,row.retry]) {
    assert.equal(attempt.rule.error,"RefinementError");
    assert.equal(attempt.commands,undefined);
    assert.deepEqual(attempt.allocated,[2,3]);
  }
  assert.equal(row.image,row.after);
  assert.deepEqual(row.pending.map(q=>[q.kind,q.attemptId]),[["Register.scan",1]]);
  assert.match(text,/retry failed the Window check before command validation/);
  assert.deepEqual(row.proof.expected,["sat","unsat","sat","unsat"]);
  // An earlier dispatch could have succeeded. Remove only the lower bound
  // on the free clock and retain every check of the original failure.
  assert.deepEqual(solve(script.replace("(<= 7531 ","(<= 3000 ")),["sat","unsat","sat","sat"]);
  for (const change of [x=>x.retry.allocated.pop(),x=>x.retry.rule.value++,x=>x.refusal.field="sent.other",
    x=>x.retry.commands=[]]) {
    const stale=clone(report);
    change(stale.rows[0]);
    assert.deepEqual(checkedAlarms(stale,report.digest),[]);
  }
  await pressWorker(machine,dir,[7531,7531,7532,91*86400000,Number.MAX_SAFE_INTEGER]);
});

test("changing the argument type admits exactly one later millisecond",async t=>{
  const {machine,dir,row,text}=await audit(t,single);
  assert.equal(row.status,"later");
  assert.equal(row.refusal.rule.value,3000);
  assert.deepEqual(row.proof.expected,["sat","unsat","sat","sat","sat"]);
  assert.deepEqual(row.retry.input,{atMs:7531,event:{kind:"Wake",timerId:1,payload:{at:3000}}});
  assert.deepEqual(row.retry.calls.map(c=>[c.attemptId,c.payload.at]),[[2,0],[3,7531]]);
  assert.match(text,/on retry at 7531 ms the same alarm committed in Running/);
  await pressWorker(machine,dir,[3000,7530,7531],7531);
});

test("the free clock cannot change a rejected string from launch",async t=>{
  const fixed=press.replace("machine Press","machine Press(label: String)")
    .replace("Window = Instant where self < 7531",'Window = String where self != "reserved-☕"')
    .replace("record(at: Window","record(label: Window")
    .replace("Register.record(s.began,",'Register.record("normal",').replace("Register.record(now,","Register.record(label,");
  const {row}=await audit(t,fixed);
  assert.equal(row.status,"blocked");
  assert.equal(row.refusal.field,"sent.label");
  assert.equal(row.refusal.context.label,"reserved-☕");
  assert.equal(row.retry.rule.value,"reserved-☕");
});

test("the argument can pass on retry and still leave a guard in the way",async t=>{
  const mixed=press.replace("self < 7531","self != 7531")+
    "\ncontract { enforce recorded on Register.record(t) => t < 7530 }";
  const {run,digest}=await setup(t,mixed);
  const rows=checkedAlarms(clone(await run()),digest);
  assert.equal(rows.length,2);
  const row=rows.find(r=>r.refusal.rule.error==="RefinementError");
  assert.equal(row.status,"blocked");
  assert.equal(row.refusal.commands,undefined);
  assert.equal(row.retry.rule.name,"recorded");
  assert.deepEqual(row.retry.commands.map(c=>c.payload.at),[0,7532]);
});

test("a later argument failure can also precede the guard that originally refused",async t=>{
  const mixed=press.replace("self < 7531","self < 3002")+
    "\ncontract { enforce recorded on Register.record(t) => t != 3001 }";
  const {run,digest}=await setup(t,mixed);
  const rows=checkedAlarms(clone(await run()),digest);
  const row=rows.find(r=>r.refusal.rule.name==="recorded");
  assert.equal(row.status,"blocked");
  assert.equal(row.refusal.commands[1].payload.at,3001);
  assert.equal(row.retry.rule.error,"RefinementError");
  assert.equal(row.retry.rule.value,3002);
  assert.equal(row.retry.commands,undefined);
});

test("a candidate clock that fails a helper check stays open",async t=>{
  const source=window.replace("external Register {","type Working = Instant where self != 7862400000\n"+
    "fn narrow(t: Working) -> Instant { t }\nexternal Register {")
    .replace("on Wake => {","on Wake => { let tmp = narrow(now)");
  const {run,digest}=await setup(t,source);
  const result=await run();
  assert.equal(result.rows[0].status,"open");
  assert.match(result.rows[0].reason,/proposed retry failed/);
  assert.deepEqual(checkedAlarms(result,digest),[]);
});

for (const mode of ["skip retirement","skip admission","change allocation","replace failure","lose scan","skip validation"])
  test("check the retry against the independent build · "+mode,async t=>{
    const {run,digest}=await setup(t,mode==="skip validation"?single:press);
    const proto=SqliteGammaStore.prototype;
    const method=mode==="skip retirement"?"retireTimerInTx":"dispatchEvent", original=proto[method];
    let hits=0;
    t.mock.method(proto,method,function(...args){
      if (this.bootId!=="retry") return original.apply(this,args);
      hits++;
      if (mode==="skip retirement") return true;
      const m=args[0];
      if (mode==="skip admission") args[0]={...m,protocol:{...m.protocol,event(){}}};
      if (mode==="skip validation") args[0]={...m,protocol:{...m.protocol,decision(){}}};
      if (mode==="change allocation")
        args[0]={...m,step:(s,e,allocate,...rest)=>m.step(s,e,()=>allocate()+1,...rest)};
      try { return original.apply(this,args); }
      catch (e) {
        if (mode==="replace failure") throw new RefinementError(e.typeName,e.predicate,e.value);
        if (mode==="lose scan") this.db.exec("DELETE FROM outbox");
        throw e;
      }
    });
    const result=await run();
    assert.ok(hits);
    assert.equal(result.status,"disagreement",result.error);
    assert.deepEqual(checkedAlarms(result,digest),[]);
  });

function review(t,source) {
  const {file,dir}=fixture(t,source), out=join(dir,"out");
  writeFileSync(join(dir,"approval.gamma"),read("approval"));
  const job=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  assert.ifError(job.error);
  assert.equal(job.stderr,"");
  assert.equal(job.status,1);
  const result=JSON.parse(readFileSync(join(out,"report.json")));
  const {blockedAlarms:alarm,currentInduction}=result.evidence;
  const [row]=checkedAlarms(alarm,currentInduction.digest);
  const script=readFileSync(join(out,"current",row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  return {result,job,script};
}

test("a worker that remains runnable has separate evidence in both review formats",t=>{
  const {result,job,script}=review(t,rare);
  assert.equal(result.status,"review");
  assert.deepEqual(solve(script),["sat","unsat"]);
  for (const text of [brief(result),job.stdout])
    assert.match(text,/Retrying later cannot unblock CheckTimedOut at this unchanged checkpoint · 2 pending/);
  assert.match(job.stdout,/RunnableNow and handed off nothing/);
  assert.match(job.stdout,/alarm retry open .*recover/);
});

test("an argument failure keeps its verdict and its separate alarm proof in both review formats",t=>{
  const {result,job,script}=review(t,press);
  assert.equal(result.status,"failed");
  assert.deepEqual(solve(script),["sat","unsat","sat","unsat"]);
  for (const text of [brief(result),job.stdout])
    assert.match(text,/Retrying later cannot unblock Wake at this unchanged checkpoint · 1 pending/);
  assert.match(job.stdout,/Request 2 Register.record failed the Window check on sent.at before command validation/);
});
