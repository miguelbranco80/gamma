// Exercise the actual worker twice, on either side of a close/reopen.
// Leave an admitted retry at its adapter handoffs, without inventing any
// replies. A failed dispatch must leave even the earlier pending work alone.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ContractError,createRunner,sameValue as same,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {fingerprint} from "./batch-probe.mjs";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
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

// Distinguish the actual alarm refusal from a failed recovery, a different
// generated validator, or a later error after the timer already committed.
function watch(m) {
  const calls=[], decisions=[];
  const machine={...m,step(prior,event,next,now,context,...rest) {
    calls.push(structuredClone({prior,event,now,context}));
    return m.step(prior,event,next,now,context,...rest);
  },protocol:{...m.protocol,decision(...args) {
    const observed={args:structuredClone(args.slice(0,3))};
    decisions.push(observed);
    try { return m.protocol.decision(...args); }
    catch (e) { observed.error=e; throw e; }
  }}};
  return {machine,calls,decisions};
}

function verify(p,observer,frame,input,error,rule) {
  const {state:prior,context}=frame, {event,atMs:now}=input;
  const {calls,decisions}=observer;
  check(same(calls,[{prior,event,now,context}]) && decisions.length===1,
    "Wrong timer input or number of validations");
  let next=frame.next;
  const decision=p.machine.step(prior,event,()=>next++,now,context);
  check(same(decisions[0].args,[p.machine.version,decision,context]) && !decision.deferred,
    "Different generated alarm decision or validation arguments");
  if (rule) check(error instanceof ContractError && decisions[0].error===error &&
    same(p.checks.failure(error),rule),"Different alarm refusal");
  else check(!error && !decisions[0].error,"A later alarm did not commit");
  return decision.outboxCmds;
}

async function checkpoint(p,fresh,refusal,dbPath) {
  const {inputs,prior,context,rule,commands}=refusal, last=inputs.at(-1);
  const observer=watch(fresh.machine), issued=[], witness={dbPath,states:[],reboots:[]};
  return scriptedRun({...fresh,machine:observer.machine},async run=>{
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
    observer.calls.length=observer.decisions.length=0;
    let error;
    try { await run.fireForRefusal(last); } catch (e) { error=e; }
    check(same(verify(p,observer,frame,last,error,rule),commands) && same(run.wake(),ready(last.event.kind)) &&
      same(counts,[run.trace.length,run.claims.length,run.calls.length]) && !run.emits.length &&
      !db.isTransaction && image===fingerprint(db),"Refusal changed work or observations");
    return {image,frame,issued,rows,live,claims:run.claims,calls:run.calls};
  },{witness,startMs:inputs[0].atMs});
}

async function retry(p,fresh,refusal,dbPath,before,choose) {
  const {frame,live,image}=before, last=refusal.inputs.at(-1), {event}=last;
  const pending=live.filter(q=>q.status==="Pending"), dispatched=live.filter(q=>q.status==="Dispatched");
  const checkpoint={image,pending,dispatched};
  let now=last.atMs;
  const trace=[], emits=[], calls=[], observer=watch(fresh.machine);
  const store=new SqliteGammaStore({dbPath,bootId:"retry",nowMs:()=>now,onTrace:t=>trace.push(t)});
  const {db}=store, hold=new Error("Stop at the adapter");
  try {
    const runner=createRunner(observer.machine,store,{execEmit:e=>emits.push(e),
      async execSend(c){calls.push(c);throw hold;}});
    check(image===fingerprint(db),"Different alarm checkpoint after reopening");
    if (dispatched.length) {
      check(runner.wake(id).reason==="abandoned_dispatched" &&
        same(store.findAbandonedDispatched(id,now).map(q=>q.attemptId),dispatched.map(q=>q.attemptId)),
        "Outstanding work was lost on reopening");
      return {...checkpoint,reason:"An outstanding claim may answer or recover before the next alarm attempt"};
    }
    const result=choose(), blocked=result.status==="blocked";
    now=result.atMs;
    const input={event,atMs:now}, retry={input};
    let move;
    try { move=decideEarly(p,frame,input); }
    catch(e) {
      if (!blocked || !(e instanceof ContractError)) throw e;
      retry.rule=p.checks.failure(e);
    }
    check(!!retry.rule===blocked,"Alarm proof disagrees with the generated retry");
    requireThat(blocked || move?.steps.length===1 && move.frame.pending.every(q=>
      q.safeUntilMs==null || now<q.safeUntilMs) && Number.isSafeInteger(now+store.leaseDurationMs),
      "Complex or expired work at retry");
    check(same(runner.wake(id),ready(event.kind)) && image===fingerprint(db),"Retry did not start at the alarm");
    let error;
    try { await runner.pump(id); } catch (e) { error=e; }
    check(!db.isTransaction && (error===hold)===!!calls.length,"Different handoff at retry");
    retry.commands=verify(p,observer,frame,input,error===hold?undefined:error,retry.rule);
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
