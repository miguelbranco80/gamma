// Compare a paired commit against the source equations. A local call has
// an attempt number but no outbox row, timeout, claim or adapter handoff.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {contains} from "./recover-local.mjs";
import {checkRemoteExample} from "./remote-replay.mjs";
import {outbox,RequestMismatch} from "./replay-commands.mjs";
import {replayTaskPrefix} from "./reply-task-run.mjs";

const remote=c=>c.queue?.kind!=="local" ? c : {...c,queue:undefined,
  values:c.values.filter(v=>!v.field.startsWith("sent."))};

export function checkRemotePeerExample(claim,e,digest) {
  const {peer}=claim, {source,inputs,prior,context,caller,assigned,resumed}=e;
  const writer=peer.role==="writer", c=claim.cells[e.target.i], {event,atMs}=inputs.at(-1);
  check(["task","writer"].includes(peer.role) && peer[peer.role]===digest && digest &&
    peer[writer?"task":"writer"]===e.bound && e.bound && peer.reply.startsWith(peer.operation+"::"),
    "Missing or changed local peer");
  checkRemoteExample({...claim,cells:claim.cells.map(remote)},e);
  const reboots=inputs.filter(x=>x.event?.kind.endsWith("::UncertainCrash"))
    .map(({event,atMs},i)=>({attemptId:event.attemptId,kind:event.kind.split("::")[0],atMs,boot:i+1}));
  check(same(reboots,e.reboots),"Different paired recovery history");
  const {nextAttemptId,handoffAtMs,beforeTimers}=e.schedule??{}, expired=claim.event.endsWith("::Expired");
  check(Array.isArray(beforeTimers) && (e.entered || same(beforeTimers,e.timers)) &&
    nextAttemptId===source.attemptId+1 && (!e.request || e.request.attemptId===nextAttemptId) &&
    (expired ? handoffAtMs===undefined : Number.isSafeInteger(handoffAtMs) &&
      handoffAtMs>=inputs.at(-2).atMs && handoffAtMs<=atMs &&
      (claim.event.endsWith("::TimedOut") ? atMs-handoffAtMs===source.timeoutMs : atMs-handoffAtMs<source.timeoutMs)),
    "Changed paired request number or adapter clock");
  const vars={saved:prior.value,start:context,input:event.payload,now:atMs};
  function values(fields,output) {
    for (const {field,value} of fields) {
      const actual=observed(output,field);
      check(actual!==undefined && actual===valueAt(value,vars),"Different local value at "+field);
    }
  }
  if (!writer) {
    const local=c.queue?.kind==="local", waiting=caller?.waiting;
    check(!assigned && !resumed && !c.reply && caller?.writer===e.bound && caller.version===inputs.length &&
      same(caller.state,e.state) && (!peer.key || caller.id===context[peer.key] && caller.id===inputs[0].init[peer.key]) &&
      !!waiting===local,"Changed task, ticket or local wait");
    if (local) {
      const fields=c.values.filter(v=>v.field.startsWith("sent."));
      check(fields.length && c.queue.operation===peer.operation && waiting.kind==="call" &&
        waiting.operation===peer.operation && waiting.attemptId===nextAttemptId,"Different queued local call");
      values(fields,{local:true,sent:waiting.subject});
    }
    return;
  }
  const {batch,head,tail}=inputs[0].init;
  check(!caller && c.queue?.kind!=="local" && batch===context.batch &&
    batch===JSON.stringify(["writer",peer.operation,1]) && [1,2].includes(assigned?.length) &&
    new Set(assigned.map(a=>a.owner)).size===assigned.length &&
    assigned.every(a=>a.owner && a.operation===peer.operation && a.attemptId>0 && a.inputs.length &&
      (!peer.key || a.owner===a.inputs[0].init[peer.key])) && same(head,assigned[0].subject) &&
    same(tail,assigned.length===1 ? {tag:"None"} : {tag:"Some",value:assigned[1].subject}) &&
    !!c.reply===!!resumed && c.terminal===(assigned.length===Number(!!resumed)),
    "Different Writer assignment or nested caller count");
  if (resumed) {
    const first=assigned[0];
    check(c.reply.operation===peer.operation && c.reply.values.length && resumed.owner===first.owner &&
      resumed.attemptId===first.attemptId && resumed.event===peer.reply && same(resumed.answer,event.payload) &&
      contains(source.payload,first.subject),"Different local recipient or verified answer");
    values(c.reply.values,{subject:first.subject,answer:resumed.answer});
  }
}

// Keep a detached copy before any store or adapter can change it. A
// public state tag alone cannot distinguish two exits to the same state.
export function observePeer(p,calls) {
  const {machine:m}=p;
  const machine={...m,
    step(prior,event,alloc,atMs,context,...rest) {
      const before=structuredClone({prior,context,input:{atMs,event}});
      if (event.payload===undefined) delete before.input.event.payload;
      const out=m.step(prior,event,alloc,atMs,context,...rest);
      calls.push({...before,out:structuredClone(out)});
      return out;
    },
  };
  return {...p,machine};
}

export function checkDecision(call,before,move) {
  const {input,prior,context,out}=call;
  check(same(input,move.input) && same(prior,before.state) && same(context,before.context) &&
    !out.deferred && out.entered===move.entries[0] && same(out.nextState,move.frame.state) &&
    same(out.outboxCmds,move.queued[0]) && same(out.transfers??[],move.observation.transfers),
    "Different paired decision arguments, state or effects");
  const timers=out.timers.map(t=>({name:t.name,due:(t.absolute?0:input.atMs)+t.delayMs}));
  check(!out.timers.some(t=>t.absolute) && same(timers,move.entries[0]?move.frame.timers:[]),
    "Different timers on a paired decision");
}

export function peerFailure(e) {
  if (e instanceof RequestMismatch || ["ENOENT","EACCES","EROFS","ENOSPC"].includes(e.code)) throw e;
  throw new RequestMismatch("SQLite rejected the checked peer history · "+e.message);
}

export async function replayPeerTask(p,path,claim,target) {
  const calls=[], c=claim.cells[target.i], last=path.at(-1);
  check(same(eventBoundary(p).boundary,claim.boundary) && p.info.local.writer.compiled===claim.peer.writer,
    "Changed caller boundary");
  try {
    return await replayTaskPrefix(observePeer(p,calls),path,(run,record)=>{
      const {inputs,prior,state}=record, {db}=run.store;
      check(calls.length===path.length-1 && !db.isTransaction,"Missing or repeated caller step");
      for (const [i,call] of calls.entries()) checkDecision(call,path[i].frame,path[i+1]);
      const rows=outbox(run), source=rows.find(r=>r.attemptId===inputs.at(-1).event.attemptId);
      const [command]=last.queued[0], request=command && rows.find(r=>r.attemptId===command.attemptId);
      const handed=run.calls.filter(q=>q.attemptId===source?.attemptId), before=path.at(-2).frame;
      check(source && last.queued[0].length===Number(!!remote(c).queue) &&
        handed.length===Number(!claim.event.endsWith("::Expired")) &&
        !db.prepare("SELECT 1 FROM outbox WHERE instance_id<>?").get(record.caller.id),
        "Different matching task request or adapter handoff");
      const schedule={beforeTimers:before.timers,nextAttemptId:before.next,...handed.length && {handoffAtMs:handed[0].atMs}};
      const timers=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE status='Active' ORDER BY timer_id").all();
      const views=Object.fromEntries(Object.entries(p.views).map(([k,view])=>[k,view(state)]));
      check(same(views,last.observation.views) && same(prior,calls.at(-1).prior),"Changed task observations");
      const e={...record,views,target,schedule,index:c.index,entered:calls.at(-1).out.entered,
        terminal:p.machine.terminalTags.has(state.tag),timers,source,...request && {request},bound:claim.peer.writer};
      checkRemotePeerExample(claim,e,p.info.digest);
      return e;
    });
  } catch (e) { peerFailure(e); }
}
