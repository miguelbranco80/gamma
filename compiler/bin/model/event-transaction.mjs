// The normal trace omits FIFO items that are still deferred. Observe
// the inputs at machine.step too, so reversing two inert payloads cannot
// pass a replay just because it leaves the same states and commands.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {requireThat} from "./load.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {advance} from "./decision-model.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";

function call(prior,event,atMs,context,out) {
  const input={...event};
  if (input.payload===undefined) delete input.payload;
  return structuredClone({prior,input,atMs,context,out});
}

// Model one dispatch on a fresh build, including the exact order of
// attempts to replay earlier inputs. SQLite keeps eventId separately.
function expected(p,previous,step,fired) {
  const calls=[];
  let prior=previous.state;
  const {frame,observation}=advance(p,previous,step.input,(_,event,out)=>{
    const replay=event!==step.input.event;
    const row=call(prior,event,step.input.atMs,previous.context,out);
    if (replay) delete row.input.eventId;
    if (event.timerId) row.input.timerId=fired.get(event);
    calls.push({row,replay});
    if (!out.deferred) prior=out.nextState;
  });
  checkEarly(same(frame,step.frame) && same(observation,step.observation),"Different decision on the fresh build");
  return calls;
}

// The active set alone loses a timer started and retired in the same
// transaction. Rebuild the complete ledger, including its numeric IDs,
// for this fresh single-instance store.
function advanceAlarms(alarms,{input,out,atMs},replay) {
  if (input.timerId) {
    const alarm=alarms[input.timerId-1];
    checkEarly(alarm?.status===(replay?"Fired":"Active") && alarm.name===input.kind &&
      alarm.due===input.payload.at && alarm.due<=atMs,"Fired a different timer");
    if (!replay) alarm.status="Fired";
  }
  if (out.deferred) return;
  if (out.entered) for (const a of alarms) if (a.status==="Active") a.status="Cancelled";
  for (const t of out.timers) {
    const due=(t.absolute?0:atMs)+t.delayMs;
    checkEarly(Number.isSafeInteger(due),"Alarm deadline out of range");
    alarms.push({id:alarms.length+1,owner:"sample",name:t.name,due,status:"Active"});
  }
}

// A store can persist the right outbox after presenting only part of
// a decision to the validator. Compare at the validation boundary too,
// on the runner's build only, including startup and every FIFO attempt.
function observeValidation(machine) {
  const {protocol}=machine, pending=[];
  for (const [name,at] of [["init",3],["step",4]]) {
    const decide=machine[name];
    machine[name]=(...args)=>{
      const out=decide(...args);
      pending.push(structuredClone([machine.version,out,args[at]]));
      return out;
    };
  }
  machine.protocol={...protocol,decision(...args) {
    checkEarly(pending.length===1 && same(pending[0],args.slice(0,3)),"Different decision presented to validation");
    const result=protocol.decision(...args);
    pending.pop();
    return result;
  }};
  return ()=>checkEarly(!pending.length,"SQLite committed without decision validation");
}

export async function eventTransaction(p,path,position,{validation=false,inspectCommit,recovery,after,claimBefore}={}) {
  const actual=[];
  const machine={...p.machine,step(...args) {
    const out=p.machine.step(...args);
    actual.push(call(args[0],args[1],args[3],args[4],out));
    return out;
  }};
  const verified=validation && observeValidation(machine);
  const history=[];
  function onCommit(db) {
    if (verified) verified();
    inspectCommit?.(db,history.length);
    const alarms=db.prepare("SELECT timer_id AS id,instance_id AS owner,name,due_at_ms AS due,status FROM timers ORDER BY timer_id").all();
    history.push({count:actual.length,alarms});
  }
  const fired=new Map();
  const run=await replayEarly({...p,machine},path,undefined,{onCommit,fired,claimBefore,
    restartFile:recovery?.file,recovery,after:recovery?.after??after});
  const alarms=path[0].frame.timers.map((t,i)=>({...t,id:i+1,owner:"sample",status:"Active"}));
  let selected,batch,offset=0;
  function verify(i) {
    checkEarly(history[i]?.count===offset,"Unexpected calls at the transaction boundary");
    checkEarly(same(history[i].alarms,alarms),"SQLite alarm history differs from committed decisions");
  }
  checkEarly(history.length===path.length,"Missing or extra SQLite commit");
  verify(0);
  for (let i=1;i<path.length;i++) {
    const commit=run.commits[i], order=[];
    let visible=0;
    for (const {row,replay} of expected(p,path[i-1].frame,path[i],fired)) {
      checkEarly(same(row,actual[offset++]),"Different SQLite call, input order or decision");
      advanceAlarms(alarms,row,replay);
      const {out,input,atMs}=row;
      const traced=!replay || !out.deferred;
      const phase=replay?"Replay":"Step", queued=out.outboxCmds.map(q=>q.attemptId);
      const n=order.length;
      order.push({phase,input,atMs,entered:out.entered,deferred:!!out.deferred,next:out.nextState,queued});
      if (!traced) continue;
      const step=commit.decisions[visible];
      checkEarly(step?.phase===phase && step.event===input.kind && step.atMs===atMs &&
        same(step.state,out.nextState) && same(step.queued,queued) && step.deferred===!!out.deferred,
        "Missing or contradictory decision trace");
      order[n].ignored=step.ignored;
      if (i===path.length-1 && visible===position) selected={...row,step,n};
      visible++;
    }
    checkEarly(visible===commit.decisions.length,"Unexpected extra decision trace");
    verify(i);
    if (i===path.length-1) {
      const {attempts,emits,inbox}=commit;
      batch={before:run.commits[i-1].inbox,order,attempts,emits,inbox,alarms:history[i].alarms};
    }
  }
  checkEarly(selected && offset===actual.length,"Missing or extra SQLite decision");
  return {...run,selected,batch};
}

// Check the firing against the entry that armed it. The clock of the
// receiving decision can be later than both the due time and the pump.
export function alarmEvidence(claim,selected,commits,path) {
  const {step,input,atMs}=selected;
  checkEarly(!!input.timerId===claim.timer,"Wrong event source");
  if (!claim.timer) return {};
  const replay=step.phase==="Replay";
  const i=replay ? commits.findIndex(c=>c.input.event?.timerId===input.timerId) : commits.length-1;
  const trigger=commits[i], state=commits[i-1]?.state.tag;
  const origin=replay ? claim.deferredFrom?.find(t=>t.state===state) : claim;
  const armedAtMs=path.slice(0,i).findLast(s=>s.entries.some(Boolean))?.input.atMs;
  checkEarly(i>0 && origin && same(trigger.input.event,input) && trigger.decisions[0].deferred===replay &&
    (replay ? i<commits.length-1 : !claim.outside && state===claim.state) &&
    armedAtMs+origin.delayMs===input.payload.at && input.payload.at<=trigger.input.atMs &&
    trigger.input.atMs<=atMs,"Different alarm origin, deadline or replay");
  return replay ? {transfer:{state,timerId:input.timerId,armedAtMs,dueAtMs:input.payload.at,
    firedAtMs:trigger.input.atMs,replayedAtMs:atMs}} : {};
}

// Stress a direct example with a pair of earlier caller events. If
// this very input can be delayed on the prefix, put it first, followed
// by a different branch's payload. Otherwise exercise an inbox already
// supported in the state taking the decision. These are examples only.
export function deferredTrial(p,claim,direct,paths,consume) {
  const defer=i=>p.machine.source.states[direct[i].frame.state.tag]?.defer.filter(k=>p.machine.inputs.events.has(k))??[];
  let at=direct.length-3;
  while (at>=0 && !defer(at).includes(claim.event)) at--;
  const move=at>=0;
  if (!move) at=direct.length-2;
  const [other]=defer(at);
  if (!other) return;
  const path=direct.slice(0,at+1), frame=path.at(-1).frame;
  const now=frame.now;
  let pair;
  if (move) {
    const alternate=paths[(paths.indexOf(direct)+1)%paths.length]??direct;
    pair=[direct,alternate].map(x=>x.at(-1).input.event);
  } else {
    const sample=inputsFor(p,{event:other,fields:{now}},frame,new Set()).filter(x=>valid(p,x));
    requireThat(sample.length,"No valid early caller input");
    pair=[sample[0].event,(sample[1]??sample[0]).event];
  }
  function add(input) {
    consume();
    const step=decideEarly(p,path.at(-1).frame,input);
    requireThat(step,"Inadmissible FIFO example");
    path.push(step);
    return step;
  }
  for (const [i,event] of pair.entries()) {
    const step=add({atMs:now,event:{...event,eventId:"fifo-"+i}});
    requireThat(step.steps.length===1 && step.steps[0].deferred,"Missing caller deferral");
  }
  for (const step of direct.slice(at+1,move ? -1 : undefined)) add(step.input);
  const end=path.at(-1);
  requireThat(path.at(-2).frame.deferred.length===2,"Expected two inputs before dispatch");
  const position=move?1:0;
  requireThat(!move || end.steps[position]?.phase==="Replay" &&
    end.steps[position].event===claim.event && end.states[0].tag===claim.state,
    "Expected the first buffered input to replay here");
  return {path,position};
}

// Moving a caller ahead of an entry also moves its decision clock.
// Each SQLite run has already been checked against the entire rule at
// its own clock. A change of exit needs the same payload, prior state
// and context, and an earlier decision on the first item of the FIFO.
export function deferredExample(examples,i,run) {
  const direct=examples[i];
  if (run.index===direct.index) return {example:i,...run};
  const original=direct.batch.order[direct.decision], again=run.batch.order[run.decision];
  const {eventId,...input}=original.input;
  const example=examples.findIndex(x=>x.index===run.index);
  checkEarly(example>=0 && original.phase==="Step" && eventId && again.phase==="Replay" &&
    run.decision===1 && same(input,run.batch.before[0]) && same(input,again.input) &&
    same(direct.prior,run.prior) && same(direct.context,run.context) && again.atMs<original.atMs,
    "Deferred input changed exit without an earlier clock on the same decision");
  // Keep the link to a direct witness of the selected exit. Retain
  // the source of the moved input separately for the clock comparison.
  return {example,movedFrom:i,...run};
}
