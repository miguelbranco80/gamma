// Independent schedules. No solver model chooses arrivals, branch,
// cutoff, request, timer or winning approval in these runs.
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {test} from "node:test";
import {ArithmeticError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {scriptedRun} from "../../compiler/bin/model/scripted-run.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const last=Number.MAX_SAFE_INTEGER, windowMs=6*86400000;
async function program(path,event) {
  const file=resolve(import.meta.dirname,"..",path), p=await enforcedProgram(bin,file);
  const {machine,info}=p;
  const report=await eventRules(bin,file,info.digest);
  const {cells}=checkedRules(report,info.digest).find(x=>x.event===event).claim;
  function destination(vars) {
    const matched=cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
    assert.equal(matched.length,1);
    return matched[0].to;
  }
  return {machine,destination,p};
}

function run(machine,now,init,operate) {
  const trace=[], db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now,onTrace:x=>trace.push(x)});
  const at=(clock,event)=>{ now=clock; return db.dispatchEvent(machine,"case",event); };
  const rows=name=>db.db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all();
  const snapshot=()=>[trace.length,...["envelopes","outbox","deferred_inbox","consumed_events","timers"].map(rows)];
  function rollback(f) {
    const before=snapshot();
    assert.throws(f,ArithmeticError);
    assert.deepEqual(snapshot(),before);
  }
  try {
    db.createInstance(machine,"case",init);
    operate({db,at,rows,trace,rollback});
  } finally { db.close(); }
}

test("approval uses replay time across both check orders, including the last representable cutoff",async()=>{
  const {machine,destination}=await program("exp2-payout/payout.gamma","Approve");
  const req="red:🍵", amount=37;
  const approval=(who,epoch=1)=>({who,epoch,sig:"sig:"+req+":"+who});
  const values=[{...approval("E"),sig:"bad"},approval("Z",0),approval(""),approval("A:雪",7),approval("B",8)];
  const valid=a=>a.who!=="" && a.epoch>0 && a.sig==="sig:"+req+":"+a.who;
  let failures=0, orders=0;
  for (const reversed of [true,false]) for (const when of [51,last-windowMs,last-windowMs+1])
    for (const a of values) for (const b of values) {
      const start=when-10;
      run(machine,start,{req,amount},({db,at,rows,trace,rollback})=>{
        const claims=db.claimPendingOutbox("case",start);
        if (reversed) claims.reverse();
        const pass=(t,{kind,attemptId,claimGen})=>at(t,{kind:kind+"::Pass",attemptId,claimGen});
        pass(start+1,claims[0]);
        for (const [i,payload] of [a,b].entries()) {
          assert.ok(at(start+i+2,{kind:"Approve",payload,eventId:"E"+i}).deferred);
        }
        const winner=[a,b].find(valid);
        if (winner && when>last-windowMs) {
          rollback(()=>pass(when,claims[1]));
          failures++;
          return;
        }
        orders++;
        const {state}=pass(when,claims[1]);
        const replay=trace.filter(x=>x.phase==="Replay");
        assert.equal(replay.length,2);
        for (const [i,input] of [a,b].entries()) {
          assert.equal(replay[i].nowMs,when);
          if (i && valid(a)) continue;
          const expected=valid(input)?"Paying":"WaitingApproval";
          assert.equal(destination({start:{req,amount},input,now:when}),expected);
          assert.equal(replay[i].stateTag,expected);
        }
        assert.equal(rows("deferred_inbox").length,0);
        const out=rows("outbox"), active=rows("timers").filter(t=>t.status==="Active");
        assert.equal(out.length,winner?3:2);
        assert.deepEqual(active.map(t=>t.due_at_ms),winner?[]:[when+86400000]);
        assert.equal(state.tag,winner?"Paying":"WaitingApproval");
        if (!winner) return;
        const sent=out.at(-1);
        assert.equal(sent.safe_until_ms,when+windowMs);
        assert.deepEqual(JSON.parse(sent.payload_json),{amount,key:"payout:"+req,
          token:{req,approver:winner.who,epoch:winner.epoch}});
      });
    }
  assert.deepEqual([orders,failures],[118,32]);
});

test("retry replaces the timer only before cutoff and rolls back if rearming would overflow",async()=>{
  const {machine,destination}=await program("exp1-scheduler/scheduler.gamma","RetryChild");
  const init=value=>({taskId:"T",childId:"C",safeWindowMs:{tag:"Some",value}});
  const retry={kind:"RetryChild",eventId:"retry"};
  for (const delta of [0,1,2,3158,3159,3160]) for (const until of [0,1,2,3159]) {
    run(machine,100,init(until),({at,db,rows})=>{
      for (const payload of ["a","b"]) assert.ok(at(100,{kind:"Approve",payload,eventId:payload}).deferred);
      const saved=db.getState("case").state.value, now=100+delta;
      const {state}=at(now,retry);
      const late=delta>=until, expected=late?"Draining":"Running";
      assert.equal(destination({now,saved}),expected);
      assert.equal(state.tag,expected);
      const commands=rows("outbox");
      assert.deepEqual(commands.map(c=>c.status),["Cancelled","Pending"]);
      assert.equal(commands[1].kind,late?"ChildRuntime.cancel_child":"ChildRuntime.run_child");
      assert.deepEqual(rows("deferred_inbox").map(r=>JSON.parse(r.event_json).payload),late?[]:["a","b"]);
      assert.deepEqual(rows("timers").filter(t=>t.status==="Active").map(t=>t.due_at_ms),late?[]:[now+30000]);
      if (late) assert.equal(state.value.target.tag,"ToTimedOut");
      else assert.equal(state.value.retries,1);
    });
  }
  run(machine,last-30001,init(1000),({at,rollback})=>{
    assert.ok(at(last-30001,{kind:"Approve",payload:"a",eventId:"A"}).deferred);
    rollback(()=>at(last-29999,retry));
  });
});

test("delayed retry compares the pump clock against the cutoff, even when the timer is days old",async()=>{
  const {p,destination}=await program("exp2-payout/payout.gamma","RetryNow");
  for (const delta of [-1,0,1]) await scriptedRun(p,async run=>{
    const answer=(kind,attemptId,atMs)=>run.step({atMs,event:{kind,attemptId,claimGen:1}});
    await run.step({init:{req:"X",amount:41},atMs:0});
    await answer("Checks.run_budget::Pass",1,1);
    await answer("Checks.run_compliance::Pass",2,2);
    await run.step({atMs:3,event:{kind:"Approve",eventId:"A",payload:{who:"Q",epoch:7,sig:"sig:X:Q"}}});
    await answer("Bank.bank_payout::TimedOut",3,10003);
    await answer("Bank.bank_lookup::NotFound",4,10004);
    const due=15004, now=3+windowMs+delta;
    const [timer]=run.store.findDueTimers("sample",due);
    assert.equal(timer.dueAtMs,due);
    const saved=run.state().value, input={at:due};
    assert.equal(saved.safeUntil,3+windowMs);
    await run.step({atMs:now,event:{kind:"RetryNow",timerId:timer.timerId,payload:input}});
    const expected=delta<0?"Paying":"NeedsReconciliation";
    assert.equal(destination({now,saved,input}),expected);
    assert.equal(run.state().tag,expected);
    const payments=run.calls.filter(c=>c.kind==="Bank.bank_payout");
    assert.deepEqual(payments.map(c=>c.atMs),delta<0?[3,now]:[3]);
    assert.ok(payments.every(c=>c.payload.key==="payout:X" && c.safeUntilMs===3+windowMs));
  });
});
