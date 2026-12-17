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
function expected(p,previous,step) {
  const calls=[];
  let prior=previous.state;
  const {frame,observation}=advance(p,previous,step.input,(_,event,out)=>{
    const replay=event!==step.input.event;
    const row=call(prior,event,step.input.atMs,previous.context,out);
    if (replay) delete row.input.eventId;
    calls.push({row,replay});
    if (!out.deferred) prior=out.nextState;
  });
  checkEarly(same(frame,step.frame) && same(observation,step.observation),"Different decision on the fresh build");
  return calls;
}

// The active set alone loses a timer started and retired in the same
// transaction. Rebuild the complete ledger, including its numeric IDs,
// for this fresh single-instance store.
function advanceAlarms(alarms,{input,out,atMs}) {
  if (input.timerId) {
    const alarm=alarms[input.timerId-1];
    checkEarly(alarm?.status==="Active" && alarm.name===input.kind &&
      alarm.due===input.payload.at && alarm.due<=atMs,"Fired a different timer");
    alarm.status="Fired";
  }
  if (out.deferred) return;
  if (out.entered) for (const a of alarms) if (a.status==="Active") a.status="Cancelled";
  for (const t of out.timers) {
    const due=(t.absolute?0:atMs)+t.delayMs;
    checkEarly(Number.isSafeInteger(due),"Alarm deadline out of range");
    alarms.push({id:alarms.length+1,owner:"sample",name:t.name,due,status:"Active"});
  }
}

export async function eventTransaction(p,path,position) {
  const actual=[];
  const machine={...p.machine,step(...args) {
    const out=p.machine.step(...args);
    actual.push(call(args[0],args[1],args[3],args[4],out));
    return out;
  }};
  const history=[];
  function onCommit(db) {
    const alarms=db.prepare("SELECT timer_id AS id,instance_id AS owner,name,due_at_ms AS due,status FROM timers ORDER BY timer_id").all();
    history.push({count:actual.length,alarms});
  }
  const run=await replayEarly({...p,machine},path,undefined,{onCommit});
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
    for (const {row,replay} of expected(p,path[i-1].frame,path[i])) {
      // The model numbers active timers from 1. The runner looked up
      // this due alarm by its name and original payload in SQLite.
      if (!replay && row.input.timerId) row.input.timerId=commit.input.event.timerId;
      checkEarly(same(row,actual[offset++]),"Different SQLite call, input order or decision");
      advanceAlarms(alarms,row);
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

// Stress a direct example with a pair of earlier caller events. If
// this very input can be delayed on the prefix, put it first, followed
// by a different branch's payload. Otherwise exercise an inbox already
// supported in the state taking the decision. These are examples only.
export function deferredTrial(p,claim,direct,paths,consume) {
  const defer=i=>p.machine.source.states[direct[i].frame.state.tag]?.defer??[];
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
    const alternate=paths.find(x=>x!==direct)??direct;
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
