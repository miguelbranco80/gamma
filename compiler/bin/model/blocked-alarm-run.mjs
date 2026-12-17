// Exercise the actual worker twice, on either side of a close/reopen.
// Leave an admitted retry at its adapter handoffs, without inventing any
// replies. A failed dispatch must leave even the earlier pending work alone.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ContractError,createRunner,RefinementError,sameValue as same,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {fingerprint} from "./batch-probe.mjs";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {argumentFailure,observeRequests} from "./event-multiple-payload.mjs";
import {commitStep} from "./guided-replay.mjs";
import {requireThat} from "./load.mjs";
import {checkCommands} from "./replay-commands.mjs";
import {scriptedRun} from "./scripted-run.mjs";

const id="sample";
const ready=name=>({kind:"RunnableNow",reason:"due_timer:"+name});

function envelope(db,m,frame,version) {
  const [row,other]=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id").all();
  check(!other && row?.id===id && row.machine_name===m.name && row.ver===version &&
    row.next_attempt_id===frame.next && row.schema_ver===m.version &&
    row.is_terminal===Number(m.terminalTags.has(frame.state.tag)) &&
    same(JSON.parse(row.state_json),frame.state) && same(JSON.parse(row.context_json),frame.context) &&
    !db.prepare("SELECT 1 FROM outbox WHERE instance_id<>? UNION ALL SELECT 1 FROM timers WHERE instance_id<>?").get(id,id) &&
    !db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get(),"Changed persisted timer owner, state or attempts");
}

// A failure inside step has no decision to validate. On retry the clock
// may even change which of these two stages fails.
function generated(p,frame,input) {
  const record={calls:[],admitted:[]};
  let move,error,rule;
  try { move=decideEarly({...p,machine:observeRequests(p.machine,record)},frame,input); }
  catch (e) {
    if (e===record.error && e instanceof RefinementError) rule=argumentFailure(e);
    else if (e===record.validationError && e instanceof ContractError) rule=p.checks.failure(e);
    else throw e;
    error=e;
  }
  const [call]=record.calls;
  requireThat(record.calls.length===1 && !record.admitted.length && !call.out?.deferred,
    "Expected one direct alarm decision");
  return {move,call,error,rule};
}

// The timer must actually retire inside the transaction. A worker that
// skipped retirement could leave the same rows even without rollback.
function watch(record,db) {
  record.calls=[];
  record.admitted=[];
  record.onStep=event=>{
    const timer=db.prepare("SELECT status,due_at_ms FROM timers WHERE instance_id=? AND timer_id=? AND name=?")
      .get(id,event.timerId,event.kind);
    check(db.isTransaction && timer?.status==="Fired" && timer.due_at_ms===event.payload.at,
      "Timer did not retire before the alarm decision");
  };
}

function verify(p,record,{call,rule},error) {
  check(!record.admitted.length && same(record.calls,[call]),"Different timer input, allocations or decision");
  if (rule?.error==="RefinementError") {
    check(error instanceof RefinementError && record.error===error && !record.validationError && !call.out &&
      same(argumentFailure(error),rule),"Different alarm evaluation failure");
  } else if (rule) {
    check(error instanceof ContractError && record.validationError===error && !record.error &&
      same(p.checks.failure(error),rule),"Different alarm refusal");
  } else check(!error && !record.error && !record.validationError,"A later alarm did not commit");
}

async function checkpoint(p,fresh,refusal,dbPath) {
  const {inputs,prior,context,rule,commands}=refusal, last=inputs.at(-1);
  const observer={}, issued=[], witness={dbPath,states:[],reboots:[]};
  return scriptedRun({...fresh,machine:observeRequests(fresh.machine,observer)},async run=>{
    let frame,rows;
    for (const input of inputs.slice(0,-1)) {
      requireThat(!input.event?.timerId && !input.event?.kind.endsWith("::UncertainCrash"),"Complex alarm prefix");
      const step=decideEarly(p,frame,input);
      requireThat(step?.steps.length===1 && !step.frame.deferred.length,"Buffered alarm prefix");
      await commitStep(run,step,check);
      frame=step.frame;
      rows=checkCommands(run,issued,step);
      check(same(run.state(),frame.state) && same(run.emits.splice(0),step.observation.emits),
        "Different saved alarm prefix or emissions");
    }
    const {store}=run, {db}=store;
    envelope(db,p.machine,frame,inputs.length-1);
    const timers=db.prepare("SELECT timer_id AS timerId,name,due_at_ms AS due FROM timers WHERE status='Active'").all();
    check(!db.isTransaction && same(prior,frame.state) && same(context,frame.context) &&
      same(store.getContext(id),context) && same(timers,[{timerId:last.event.timerId,...frame.timers[0]}]) &&
      frame.timers.length===1 && run.due(last)===last.event.timerId,"Different timer checkpoint");
    const live=rows.filter(q=>["Pending","Dispatched"].includes(q.status));
    check(same(live.map(q=>q.attemptId),frame.pending.map(q=>q.attemptId)) &&
      live.every(q=>q.status===(q.claimGen?"Dispatched":"Pending")),"Different outstanding alarm work");
    const image=fingerprint(db), counts=[run.trace.length,run.claims.length,run.calls.length];
    const trial=generated(p,frame,last);
    const {operation,line,...failure}=rule;
    check(rule.error==="RefinementError" ? same(trial.rule,failure) && same(trial.call.allocated,refusal.allocated) &&
      !commands : same(trial.rule,rule) && same(trial.call.out?.outboxCmds,commands),"Changed original refusal");
    watch(observer,db);
    let error;
    try { await run.fireForRefusal(last); } catch (e) { error=e; }
    verify(fresh,observer,trial,error);
    check(same(run.wake(),ready(last.event.kind)) &&
      same(counts,[run.trace.length,run.claims.length,run.calls.length]) && !run.emits.length &&
      !db.isTransaction && image===fingerprint(db),"Refusal changed work or observations");
    return {image,frame,issued,rows,live,claims:run.claims,calls:run.calls,trial};
  },{witness,startMs:inputs[0].atMs});
}

async function retry(p,fresh,refusal,dbPath,before,choose) {
  const {frame,live,image}=before, last=refusal.inputs.at(-1), {event}=last;
  const pending=live.filter(q=>q.status==="Pending"), dispatched=live.filter(q=>q.status==="Dispatched");
  const checkpoint={image,pending,dispatched};
  let now=last.atMs;
  const trace=[], emits=[], calls=[], observer={};
  const store=new SqliteGammaStore({dbPath,bootId:"retry",nowMs:()=>now,onTrace:t=>trace.push(t)});
  const {db}=store, hold=new Error("Stop at the adapter");
  try {
    const runner=createRunner(observeRequests(fresh.machine,observer),store,{execEmit:e=>emits.push(e),
      async execSend(c){calls.push(c);throw hold;}});
    check(image===fingerprint(db),"Different alarm checkpoint after reopening");
    if (dispatched.length) {
      check(runner.wake(id).reason==="abandoned_dispatched" &&
        same(store.findAbandonedDispatched(id,now).map(q=>q.attemptId),dispatched.map(q=>q.attemptId)),
        "Outstanding work was lost on reopening");
      return {...checkpoint,reason:"An outstanding claim may answer or recover before the next alarm attempt"};
    }
    const result=choose(before.trial), blocked=result.status==="blocked";
    now=result.atMs;
    const input={event,atMs:now}, retry={input};
    const trial=generated(p,frame,input), {move,rule,call}=trial;
    if (rule) retry.rule=rule;
    if (call.out) retry.commands=call.out.outboxCmds;
    else retry.allocated=call.allocated;
    // The projection only needs to include every real commit. A proposed
    // time can still hit an unrelated evaluation error in the handler.
    requireThat(blocked || !rule,"The proposed retry failed during evaluation or validation");
    check(!blocked || rule,"Alarm proof disagrees with the generated retry");
    requireThat(blocked || move?.steps.length===1 && move.frame.pending.every(q=>
      q.safeUntilMs==null || now<q.safeUntilMs) && Number.isSafeInteger(now+store.leaseDurationMs),
      "Complex or expired work at retry");
    check(same(runner.wake(id),ready(event.kind)) && image===fingerprint(db),"Retry did not start at the alarm");
    watch(observer,db);
    let error;
    try { await runner.pump(id); } catch (e) { error=e; }
    check(!db.isTransaction && (error===hold)===!!calls.length,"Different handoff at retry");
    verify(fresh,observer,trial,error===hold?undefined:error);
    if (blocked) {
      check(!trace.length && !calls.length && !emits.length && same(runner.wake(id),ready(event.kind)) &&
        image===fingerprint(db),"Retry changed durable work or observations");
    } else {
      const {state,pending,timers}=move.frame;
      envelope(db,p.machine,move.frame,refusal.inputs.length);
      const rows=checkCommands({store,claims:[...before.claims,...calls],calls:[...before.calls,...calls]},before.issued,move);
      const active=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE status='Active' ORDER BY timer_id").all();
      check(same(runner.getState(id).state,state) && same(store.getContext(id),frame.context) &&
        trace.length===1 && trace[0].eventKind===event.kind && trace[0].nowMs===now &&
        same(emits,move.observation.emits) && same(active,timers) &&
        db.prepare("SELECT status FROM timers WHERE timer_id=?").get(event.timerId)?.status==="Fired" &&
        rows.every((r,i)=>r.status===(pending.some(q=>q.attemptId===r.attemptId)?"Dispatched":
          before.rows[i]?.status==="Pending"?"Cancelled":before.rows[i]?.status)) &&
        same(calls.map(c=>c.attemptId),pending.map(q=>q.attemptId)),"Changed timer commit or subsequent claims");
      Object.assign(retry,{state,timers,calls});
    }
    return {...checkpoint,...result,retry,after:fingerprint(db)};
  } finally { store.close(); }
}

export async function alarmReplay(p,fresh,refusal,choose) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-alarm-")), dbPath=join(dir,"alarm.db");
  try {
    const before=await checkpoint(p,fresh,refusal,dbPath);
    const result=await retry(p,fresh,refusal,dbPath,before,choose);
    const db=new DatabaseSync(dbPath,{readOnly:true});
    try { check(fingerprint(db)===(result.after??before.image),"Different durable work after retry close"); }
    finally { db.close(); }
    return result;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
