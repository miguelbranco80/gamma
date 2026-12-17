// Observe the whole prefix in a fresh runner. A table of public answers
// cannot distinguish two replies saving different data under one label,
// or two visits to the same state that issued different requests.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {evaluate,matchesRule} from "./decision-rule.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {optionsMatch} from "./event-options.mjs";
import {valueAt} from "./event-values.mjs";
import {commitStep} from "./guided-replay.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {commitReplyStep} from "./reply-prefixes.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {fault} from "./source-inputs.mjs";

const crash=step=>step.input.event?.kind.endsWith("::UncertainCrash");
export const recoveryLeaseMs=1;
const variables=(prior,context,input)=>({saved:prior.value,start:context,input:input.event.payload,now:input.atMs});
const fits=(cell,vars)=>!cell.condition || matchesCondition(cell.condition,vars);

export function matchesRemote(claim,target,prior,context,input) {
  if (prior?.tag!==claim.state || input.event?.kind!==claim.event) return false;
  const vars=variables(prior,context,input), cell=claim.cells[target.i];
  return fits(cell,vars) && (target.part===undefined || matchesRule(cell.calculation.cases[target.part].rule,vars)) &&
    (!target.flag || observed(vars,target.flag)===target.value);
}

// Standalone histories record the previous durable counter and alarm,
// and the time of the actual adapter call. A timeout is relative to the
// call, a new alarm to this decision. A stay keeps the existing deadline.
function checkSchedule({schedule,inputs,entered,timers,source,request,requests,abandoned}) {
  const {beforeTimers,nextAttemptId,handoffAtMs}=schedule;
  const {atMs,event}=inputs.at(-1), kind=event.kind;
  const time=t=>Number.isSafeInteger(t) && t>=0;
  check(inputs[0].init && inputs.every(({atMs},i)=>time(atMs) && (!i || inputs[i-1].atMs<=atMs)) &&
    time(source.timeoutMs) && Number.isSafeInteger(nextAttemptId) && source.attemptId<nextAttemptId &&
    (entered || same(timers,beforeTimers)),"Different reply clock, alarm or next attempt");
  if (kind.endsWith("::Expired")) check(handoffAtMs===undefined,"Expired request reached an adapter");
  else {
    const elapsed=atMs-handoffAtMs;
    check(time(handoffAtMs) && elapsed>=0 && (source.safeUntilMs===null || handoffAtMs<source.safeUntilMs) &&
      (!abandoned || abandoned.sentAtMs===handoffAtMs) &&
      (kind.endsWith("::UncertainCrash") || (kind.endsWith("::TimedOut") ?
        elapsed===source.timeoutMs : elapsed<source.timeoutMs)),"Different reply handoff or timeout");
  }
  const issued=requests??(request?[request]:[]);
  check(issued.every((q,i)=>q.attemptId===nextAttemptId+i && q.claimGen===Number(q.status==="Dispatched")),
    "Different request position or generation");
}

// Match the condition against the actual input and previous state.
// Comparing only the destination could borrow a sibling's example.
export function checkRemoteExample(claim,example) {
  const {target,prior,context,inputs,index,entered,state,terminal,timers,request,source,reboots}=example;
  const input=inputs.at(-1), {event,atMs}=input;
  const vars=variables(prior,context,input), c=claim.cells[target.i];
  if (example.schedule) checkSchedule(example);
  const fresh=claim.fresh;
  check((!fresh?.liveFlag || observed(vars,fresh.liveFlag)===true) &&
    (fresh?.absent??[]).every(key=>observed(vars,key)===false) &&
    (fresh?.pending??[]).every(({field,value,single})=>
      typeof single==="boolean" && typeof value==="boolean" && observed(vars,field)===value),
    "Missing fresh reply invariant");
  check(matchesRemote(claim,target,prior,context,input) && claim.cells.filter(x=>fits(x,vars)).length===1 &&
    c.index===index && c.entered===entered && c.to===state.tag && c.terminal===terminal,
    "Committed reply disagrees with the proved exit");
  check(source.kind===claim.event.split("::")[0] && source.status==="Settled" &&
    source.attemptId===event.attemptId && source.claimGen===event.claimGen && source.claimGen===1,
    "Different settled reply");
  const {abandoned:a}=example;
  const crashes=inputs.filter(input=>crash({input}));
  check(reboots.length+Number(!!a)===crashes.length && reboots.every((b,i)=>{
    const input=crashes[i];
    return b.boot===i+1 && b.atMs===input.atMs && b.attemptId===input.event.attemptId &&
      b.kind+"::UncertainCrash"===input.event.kind;
  }),"Different worker restart");
  if (a) check(crash({input}) && a.boot===reboots.length+1 && a.attemptId===source.attemptId &&
    a.claimGen===source.claimGen && a.kind===source.kind && !source.readonly && a.atMs===atMs &&
    Number.isSafeInteger(a.sentAtMs) && a.sentAtMs>=0 && a.leaseMs===recoveryLeaseMs &&
    a.sentAtMs+a.leaseMs<=atMs && a.siblings.length && new Set(a.siblings).size===a.siblings.length &&
    a.siblings.every(id=>Number.isSafeInteger(id) && id>0 && id!==a.attemptId),
    "Different abandoned write or live siblings");
  if (event.kind.endsWith("::Expired")) check(Number.isSafeInteger(source.safeUntilMs) &&
    atMs>=source.safeUntilMs && event.payload.at===atMs,"Expiry before the request cutoff");
  if (example.pause) check(event.kind.endsWith("::Expired") && inputs.at(-2).event.timerId &&
    example.pause.attemptId===event.attemptId && example.pause.claimedAtMs===inputs.at(-2).atMs &&
    example.pause.untilMs===atMs,"Different dispatch pause before expiry");
  if (c.calculation) {
    const {cases,test}=c.calculation;
    const selected=cases.filter(x=>matchesRule(x.rule,vars));
    check(selected.length===1 && evaluate(test,vars)===selected[0].take,
      "Different calculation on this reply");
  }
  if (entered) check(same(timers,c.arm ? [{name:c.arm.event,due:atMs+c.arm.delayMs}] : []),
    "Different active alarm after the reply");
  check(!!c.queue===!!request && c.requests?.length===example.requests?.length,
    "Different request count on this reply");
  const output={saved:state.value,sent:request?.payload};
  check(optionsMatch(c,vars,output),"Different optional or tagged result on this reply");
  function verify(values,site,q) {
    if (site) check(q && q.kind===site.operation && q.readonly===(site.kind==="read") &&
      (q.safeUntilMs!=null)===values.some(v=>v.field==="safeUntil") && ["Pending","Dispatched"].includes(q.status),
      "Different queued request on this reply");
    const sent=q?.payload;
    for (const {field,value} of values) {
      const actual=field==="timeout" ? q?.timeoutMs : field==="safeUntil" ? q?.safeUntilMs : observed({...output,sent},field);
      check(actual!==undefined && actual===valueAt(value,{...vars,sent}),"Reply disagrees on "+field);
    }
  }
  verify(c.values,c.queue,request);
  c.requests?.forEach((site,i)=>verify(site.values,site,example.requests[i]));
}

// Inspect durable payloads, retirement and generated calls separately.
// An earlier queued request may have been claimed or cancelled by now.
function checkpoint(run,p,step,i,issued,settled) {
  const {db}=run.store,{frame,input,observation}=step;
  const env=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
  const state=run.state(),context=run.store.getContext("sample");
  check(!db.isTransaction && env?.schema_ver===p.machine.version && env.ver===i+1 &&
    env.next_attempt_id===frame.next && env.is_terminal===Number(observation.done) &&
    same(state,frame.state) && same(context,frame.context) && same(JSON.parse(env.state_json),state) &&
    same(JSON.parse(env.context_json),context),"SQLite saved a different reply state or context");
  const views=Object.fromEntries(Object.entries(p.views).map(([k,view])=>[k,view(state)]));
  check(same(views,observation.views),"Different public read in a reply history");
  const rows=checkCommands(run,issued,step);
  check(!db.prepare("SELECT 1 FROM outbox WHERE instance_id<>'sample' LIMIT 1").get(),
    "SQLite assigned a request to a different instance");
  if (input.event?.attemptId) settled.add(input.event.attemptId);
  const live=new Set(frame.pending.map(q=>q.attemptId));
  for (const {attemptId:id,status,claimGen} of rows) {
    const expected=settled.has(id) ? "Settled" : !live.has(id) ? "Cancelled" : claimGen ? "Dispatched" : "Pending";
    check(status===expected,"SQLite changed request status on a reply");
  }
  return {rows,state,context,terminal:!!env.is_terminal,views};
}

// Firing a timer and claiming its output share one pump. An expiry of
// that very request must be observed inside the pump. Pause the worker
// after its durable claim, before it checks the cutoff or calls a host.
function pauseForExpiry(path) {
  const last=path.at(-1), prior=path.at(-2), {event,atMs}=last.input;
  if (!event.kind.endsWith("::Expired") || !prior.input.event?.timerId) return;
  const [q]=prior.queued.flat();
  requireThat(prior.queued.flat().length===1 && q.attemptId===event.attemptId && prior.frame.pending.length===1 &&
    !prior.frame.timers.length && !last.frame.timers.length && Number.isSafeInteger(q.safeUntilMs) &&
    q.safeUntilMs<=atMs && atMs>=prior.input.atMs,"Complex expiry during a timer pump");
  return {attemptId:q.attemptId,untilMs:atMs};
}

async function expiryPump(run,witness,pause,path,received,alarms,record) {
  const prior=path.at(-2), last=path.at(-1), event=prior.input.event;
  const active=alarms.filter(a=>a.status==="Active");
  requireThat(active.length===1,"Multiple alarms in an expiry pump");
  const [alarm]=active;
  const timer={...prior.input,event:{...event,timerId:alarm.id}};
  const verify=input=>{
    const {db}=run.store;
    const saved=db.prepare("SELECT timer_id AS id,instance_id AS owner,name,due_at_ms AS due,status FROM timers ORDER BY timer_id").all();
    check(same(alarms,saved) && same(received.at(-1),input) &&
      !db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get(),"Changed timer, inbox or input during expiry");
  };
  witness.beforeClaim=()=>{
    check(alarm.status==="Active" && event.kind===alarm.name && event.payload.at===alarm.due,
      "Different or repeated firing before expiry");
    alarm.status="Fired";
    verify(timer);
    record(path.length-2,timer);
  };
  const delivered=await commitStep(run,{input:prior.input,steps:[...prior.steps,...last.steps]},check);
  check(same(delivered.event,timer.event) && pause.claimedAtMs===timer.atMs &&
    same(run.emits.splice(0),[...prior.observation.emits,...last.observation.emits]),
    "Different firing, handoff time or emission on expiry");
  verify(last.input);
  record(path.length-1,last.input);
}

export async function replayRemote(p,path,claim,target,observeRows) {
  check(same(eventBoundary(p).boundary,claim.boundary) && p.machine.inputs.replies.has(claim.event) &&
    (!claim.boundary?.deferred.length || same(claim.fifo?.possible,p.machine.source.states[claim.state].defer)) &&
    !p.machine.local && !p.machine.keyedReplies?.size,
    "Changed remote decision boundary");
  const pause=pauseForExpiry(path);
  const abandon=crash(path.at(-1)) && path.at(-2).frame.pending.length>1;
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-remote-"));
  const witness={states:[],reboots:[],...dir && {dbPath:join(dir,"run.db")},
    ...abandon && {leaseMs:recoveryLeaseMs,abandonAttempt:path.at(-1).input.event.attemptId}};
  const received=[], calls=[], machine=observingInputs(p.machine,received);
  const step=machine.step;
  machine.step=(prior,event,allocate,atMs,context,...rest)=>{
    const before=structuredClone({prior,context});
    const out=step(prior,event,allocate,atMs,context,...rest);
    calls.push({...before,out:structuredClone(out)});
    return out;
  };
  try {
    return await scriptedRun({...p,machine},async run=>{
      const alarms=[],issued=[],settled=new Set(),inputs=[];
      let last;
      function record(i,input) {
        const item=path[i];
        inputs.push(input);
        check(received.length===i+1 && calls.length===i,"Unexpected extra decision in reply prefix");
        if (i) {
          const {prior,context,out}=calls[i-1];
          check(same(prior,last.state) && same(context,last.context) && !out.deferred &&
            same(out.nextState,item.frame.state) && out.entered===item.entries[0] &&
            same(out.outboxCmds,item.queued[0]),"Changed arguments or result at the SQLite decision");
        }
        last=checkpoint(run,p,item,i,issued,settled);
      }
      for (const [i,item] of path.entries()) {
        if (pause && i===path.length-2) {
          await expiryPump(run,witness,pause,path,received,alarms,record);
          break;
        }
        if (item.input.event?.kind.endsWith("::Expired"))
          requireThat(!run.claims.some(c=>c.attemptId===item.input.event.attemptId),"Request already handed off");
        const delivered=await commitReplyStep(run,item,received,alarms,check,"sample");
        record(i,{atMs:item.input.atMs,...delivered});
      }
      check(same(witness.states,path.map(x=>x.frame.state)),"Changed committed states in reply history");
      const {prior,out}=calls.at(-1),{rows,...end}=last;
      const c=claim.cells[target.i],event=inputs.at(-1).event;
      check(out.timers.length===Number(!!c.arm) && (!c.arm || !out.timers[0].absolute &&
        out.timers[0].name===c.arm.event && out.timers[0].delayMs===c.arm.delayMs),
        "Different alarm on the deciding reply");
      check(out.outboxCmds.length===(c.requests?.length??Number(!!c.queue)),
        "Different number of requests on the deciding reply");
      const source=rows.find(r=>r.attemptId===event.attemptId);
      const requests=out.outboxCmds.map(q=>rows.find(r=>r.attemptId===q.attemptId));
      const handed=run.calls.filter(x=>x.attemptId===event.attemptId);
      check(source && handed.length===Number(!event.kind.endsWith("::Expired")),
        "Different handoff for the matching reply");
      const before=path.at(-2).frame;
      const schedule={beforeTimers:before.timers,nextAttemptId:before.next,
        ...handed.length && {handoffAtMs:handed[0].atMs}};
      const timers=alarms.filter(a=>a.status==="Active").map(({name,due})=>({name,due}));
      const example={target,index:c.index,inputs,prior,entered:out.entered,...end,timers,source,schedule,
        ...c.requests ? {requests} : c.queue && {request:requests[0]},...pause && {pause},
        ...witness.abandoned && {abandoned:witness.abandoned},reboots:witness.reboots};
      checkRemoteExample(claim,example);
      observeRows?.(structuredClone(rows));
      return example;
    },{witness,pause});
  } catch (e) {
    // This path has already passed the generated validators. A fresh
    // runner rejecting its persisted state must invalidate all evidence.
    if (fault(e) || e instanceof ContractError || e instanceof SyntaxError)
      throw new RequestMismatch("Fresh SQLite replay rejected a checked history · "+e.message);
    throw e;
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}
