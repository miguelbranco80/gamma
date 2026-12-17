// Recreate a prefix in an ordinary SQLite runner. Dispatch the new
// caller directly so both the durable image and the acknowledgement
// are visible. A queued input receives no second ID on later replay.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check,replayEarly} from "./early-input-run.mjs";
import {checkCommands,RequestMismatch,snapshot} from "./replay-commands.mjs";

const id="sample";
const body=({kind,payload})=>({kind,...payload!==undefined && {payload}});
const sqlQueue=rows=>rows.map(r=>JSON.parse(r.event_json));
const signature=q=>[q.attemptId,q.kind,q.payload??null,q.timeoutMs,!!q.readonly,q.safeUntilMs??null];

function observe(m,db,seen) {
  const record=(...args)=>{
    check(db.isTransaction,"Caller validation outside the transaction");
    seen.push(structuredClone(args));
  };
  return {...m,step(state,input,allocate,atMs,context,...rest) {
    record("step",state,input,atMs,context);
    return m.step(state,input,allocate,atMs,context,...rest);
  },protocol:{...m.protocol,event(event) {
    m.protocol.event(event);
    record("input",event);
  },decision(...args) {
    m.protocol.decision(...args);
    record("decision",...args.slice(0,3));
  }}};
}

function deliver(p,fresh,row,path,step,run) {
  const {store}=run,{db}=store,m=fresh.machine;
  const prior=path.at(-1).frame, {input:{event,atMs},frame,observation}=step;
  const defer=row.kind==="defer", ignore=row.kind==="ignore";
  check(event.kind===row.event && event.eventId && prior.state.tag===row.state && atMs===store.nowMs() &&
    step.steps.length===1 && step.steps[0].phase==="Step" && !(step.entries[0] && prior.deferred.length),
    "Need one direct caller decision");
  const seen=[], machine=observe(m,db,seen), trace=run.trace.length;
  const [[before],oldWork,oldTimers,queue,receipts,owner]=snapshot(run);
  let next=prior.next;
  const expected=p.machine.step(prior.state,event,()=>next++,atMs,prior.context);
  const version=before.ver+Number(!defer);
  const result=store.dispatchEvent(machine,id,structuredClone(event));
  const image=snapshot(run), [[env],work,timers,inbox,ids,who]=image;
  check(!db.isTransaction && same(seen,[["input",event],["step",prior.state,event,atMs,prior.context],
    ["decision",m.version,expected,prior.context]]) && run.trace.length===trace+1 &&
    same(run.trace.at(-1),{phase:"Step",event:event.kind,state:frame.state.tag,atMs,deferred:defer,ignored:ignore}),
    "Different direct caller input, decision or validation");
  check(same(result,{accepted:true,duplicate:false,deferred:defer,state:frame.state,version,emits:observation.emits}) &&
    !!expected.deferred===defer && env.ver===version && env.next_attempt_id===next && next===frame.next &&
    image[0].length===1 && env.schema_ver===m.version && env.id===id && env.is_terminal===Number(observation.done) &&
    same(JSON.parse(env.state_json),frame.state) && same(JSON.parse(env.context_json),prior.context) &&
    same(owner,who) && same(who,[{instance_id:id,machine_name:m.name}]) &&
    same(ids,[...receipts,{instance_id:id,event_id:event.eventId}]) &&
    [...work,...timers,...inbox,...ids].every(x=>x.instance_id===id),"Different SQLite state, receipt or caller response");
  const commands=checkCommands(run,[],{queued:[...path,step].flatMap(s=>s.queued)});
  const live=commands.filter(q=>["Pending","Dispatched"].includes(q.status));
  check(same(live.map(signature),frame.pending.map(signature)) &&
    same(timers.filter(t=>t.status==="Active").map(t=>({name:t.name,due:t.due_at_ms})),frame.timers) &&
    same(inbox.slice(0,queue.length),queue) && same(sqlQueue(inbox),frame.deferred.map(body)) &&
    inbox.length===queue.length+Number(defer),"Different SQLite requests, alarms or deferred inputs");
  if (defer || ignore) {
    check(same(expected,{nextState:prior.state,entered:false,...defer && {deferred:true},
      emits:[],outboxCmds:[],cancelledAttempts:[],timers:[]}) && same(work,oldWork) && same(timers,oldTimers) &&
      same(frame.state,prior.state) && (!defer || same(env,before) && same(sqlQueue(inbox).at(-1),body(event))),
      "An ignored or deferred input changed the machine");
  }
  const duplicate=store.dispatchEvent(machine,id,structuredClone(event));
  check(same(duplicate,{accepted:false,duplicate:true,deferred:false,version,state:frame.state,emits:[]}) &&
    same(image,snapshot(run)) && run.trace.length===trace+1 && seen.length===3 && !db.isTransaction,
    "A duplicate caller changed SQLite or ran another decision");
  return {prior:prior.state,before:sqlQueue(queue),inbox:sqlQueue(inbox),state:frame.state,
    revision:before.ver,version,deferred:defer,duplicate:duplicate.duplicate};
}

export async function deferralTrial(p,fresh,row,path,step) {
  let sample;
  const run=await replayEarly(fresh,path,undefined,{after(r) {
    try { sample=deliver(p,fresh,row,path,step,r); }
    catch (e) {
      if (e instanceof RequestMismatch) throw e;
      throw new RequestMismatch("Fresh SQLite caller failed · "+e.message);
    }
  }});
  return {inputs:[...run.commits.map(c=>c.input),step.input],...sample};
}
