// Keep the empty-inbox example for every live decision. Replay the
// same prefix with two earlier callers in another fresh SQLite store.
// The transaction can retire a request or an alarm it has just created.
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {callerTransaction,checkRecovery} from "./remote-restart.mjs";
import {eventSamples} from "./event-words.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {checkedExclusions,excludeDestinations,excludedAt} from "./remote-fifo-exclusions.mjs";
import {checkMixed,mixedPairs} from "./remote-mixed.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,substitute,valid} from "./source-inputs.mjs";

// The closure is an overapproximation. A missing witness keeps the
// decision open. It never proves that a replay destination is impossible.
function destinations(claim,example) {
  const cell=claim.cells[example.target.i];
  const entry=claim.fifo.closure.find(x=>x.from===cell.to);
  check(entry?.states[0]===cell.to,"Missing FIFO destination");
  if (!cell.entered || entry.states.length===1) return [cell.to];
  return entry.states.filter(tag=>tag!==cell.to || entry.repeat);
}

function pairs(claim,e) {
  const {fifo}=claim;
  if (fifo.mixed) return mixedPairs(fifo,claim.cells[e.target.i]);
  const [kind]=fifo.possible;
  return [{order:[kind,kind],tags:destinations(claim,e)}];
}

const requests=e=>e.requests??(e.request?[e.request]:[]);
const payload=({eventId,...event})=>event;

// A checked direct example supplies the previous state, context, source
// attempt and all decision assignments. Queue IDs are compared in order.
// Read final statuses from the committed store, including cancelled rows.
export function compareCallers(claim,e,trial,count) {
  const {inputs,batch,state,timers,outbox}=trial;
  const {before,order,alarms,inbox,attempts}=batch, [decision,...later]=order;
  const early=inputs.slice(-count-1,-1), input=inputs.at(-1);
  const cell=claim.cells[e.target.i], queued=requests(e);
  checkRecovery(e,trial);
  const entered=later.some(d=>d.entered);
  const issued=id=>outbox.find(q=>q.attemptId===id);
  check(same([...inputs.slice(0,-count-1),input],e.inputs) && same(issued(input.event.attemptId),e.source) &&
    early.length===count && early.every(({event},i)=>claim.fifo.possible.includes(event.kind) && event.eventId==="early-"+i) &&
    same(early.map(x=>payload(x.event)),before) && (claim.fifo.mixed || !same(before[0],before[1])),"Different deferred callers or reply");
  check(decision.phase==="Step" && !decision.ignored && !decision.deferred && same(decision.input,input.event) &&
    decision.entered===cell.entered && same(decision.next,e.state) && same(decision.queued,queued.map(q=>q.attemptId)) &&
    queued.every(q=>q.claimGen===Number(!!trial.recovery) &&
      same(issued(q.attemptId),{...q,claimGen:0,status:entered?"Cancelled":"Pending"})),
    "Different decision or request before caller replay");
  check(same(attempts,outbox.map(({attemptId,status})=>({attemptId,status}))) &&
    order.every(d=>d.atMs===input.atMs && d.queued.every(id=>issued(id))) &&
    same(timers,alarms.filter(a=>a.status==="Active").map(({name,due})=>({name,due}))) &&
    (!cell.arm || alarms.some(a=>a.name===cell.arm.event && a.due===input.atMs+cell.arm.delayMs &&
      a.status===(entered?"Cancelled":"Active"))),"Different committed requests or alarms after caller replay");
  // Include skipped items in their original order and the unvisited suffix
  // after terminal entry. The mixed inventory excludes repeated passes.
  const retained=[...later.filter(d=>d.deferred).map(d=>d.input),...before.slice(later.length)];
  if (claim.fifo.mixed) checkMixed(claim.fifo,cell,trial);
  check(later.length<=count && later.every((d,i)=>d.phase==="Replay" && same(d.input,before[i])) &&
    (cell.entered && !cell.terminal ? later.length>0 : !later.length) &&
    same(inbox,retained) && same(state,order.findLast(d=>!d.deferred).next),
    "Different caller order, retained inbox or committed state");
}

export function checkBuffered(row,digest=row.fifoExclusions?.digest) {
  const {claim,examples,buffered}=row;
  checkedExclusions(row,digest);
  if (!claim.fifo?.decision) return check(!buffered && !claim.fifo?.closure,"Unexpected FIFO trial");
  const targets=[], goals=[];
  for (const [example,e] of examples.entries()) for (const {order,tags} of pairs(claim,e)) {
    const excluded=excludedAt(row.fifoExclusions,e.target.i);
    check(tags.some(tag=>!excluded.includes(tag)),"Missing concrete FIFO pair");
    for (const tag of tags) {
      if (excluded.includes(tag)) goals.push({example,order,tag});
      else targets.push([example,order,tag]);
    }
  }
  check(claim.fifo.possible.length===(claim.fifo.mixed?2:1) && buffered?.length===targets.length &&
    same(goals,row.fifoExclusions?.goals??[]) &&
    same(buffered.map(t=>[t.example,t.batch.before.map(x=>x.kind),t.state.tag]),targets),
    "Missing or repeated buffered example");
  for (const t of buffered) compareCallers(claim,examples[t.example],t,2);
}

// Observe the guarded exchanges on the runner only. The discovery model
// also invokes exchange through checks.incoming on its own machine.
export async function replayCallers(fresh,claim,e,example,path,count) {
  const m=fresh.machine, seen=[];
  check(same(eventBoundary(fresh).boundary,claim.boundary) &&
    same(m.source.states[claim.state].defer,claim.fifo.possible),"Changed buffered reply boundary");
  const machine={...m,protocol:{...m.protocol,exchange(...args) {
    seen.push(structuredClone(args.slice(0,4)));
    return m.protocol.exchange(...args);
  }}};
  function inspectCommit(db,i) {
    const {frame}=path[i], env=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
    check(env && same(JSON.parse(env.state_json),frame.state) && same(JSON.parse(env.context_json),frame.context) &&
      ["outbox","deferred_inbox","consumed_events"].every(table=>
        !db.prepare("SELECT 1 FROM "+table+" WHERE instance_id<>'sample' LIMIT 1").get()),
      "Different FIFO state, context or owner in SQLite");
  }
  const {selected,batch,commits,requests:outbox,calls,recovery}=
    await callerTransaction({...fresh,machine},path,{validation:true,inspectCommit},e,count);
  const {prior,context,out}=selected, cell=claim.cells[e.target.i];
  const inputs=commits.map(c=>c.input), replies=inputs.filter(x=>x.event?.attemptId);
  const expected=replies.map(({event})=>{
    const [kind,tag]=event.kind.split("::"), q=outbox.find(r=>r.attemptId===event.attemptId);
    return [kind,q.payload,context,{tag,value:event.payload}];
  });
  const handed=calls.filter(c=>c.attemptId===e.source.attemptId);
  check(same(seen,m.protocol.guarded?expected:[]) && handed.length===1 && handed[0].atMs===e.schedule.handoffAtMs &&
    same(commits.at(-2).timers,e.schedule.beforeTimers) && path.at(-2).frame.next===e.schedule.nextAttemptId,
    "Different guarded exchange, handoff or prior alarm");
  check(selected.n===0 && same(prior,e.prior) && same(context,e.context) &&
    out.timers.length===Number(!!cell.arm) && (!cell.arm || !out.timers[0].absolute &&
      out.timers[0].name===cell.arm.event && out.timers[0].delayMs===cell.arm.delayMs) &&
    commits.slice(-count-1,-1).every(c=>c.decisions.length===1 && c.decisions[0].deferred && same(c.state,prior)),
    "Changed caller deferral, reply arguments or alarm");
  const {state,timers,views}=commits.at(-1);
  const trial={example,inputs,batch,outbox,state,timers,views,...recovery && {recovery},terminal:m.terminalTags.has(state.tag)};
  compareCallers(claim,e,trial,count);
  return trial;
}

function callers(plan,p,event,e,gaps) {
  const now=e.inputs.at(-1).atMs;
  const step={from:e.state.tag,event,fields:{now}};
  const frame={context:e.context,state:e.state,now};
  const seeds=inputsFor(p,step,frame,gaps).filter(i=>valid(p,i));
  const hints=p.machine.source.states[step.from]?.on[event] ? eventSamples(plan,step,frame,seeds) : seeds;
  const values=new Map();
  const add=input=>{ if (valid(p,input)) values.set(JSON.stringify(input.event),input.event); };
  // Four arbitrary values may all be on one side of the saved threshold.
  // Try its neighbours too. Only the validated SQLite path is evidence.
  const h=plan.handlers.find(k=>k.from===step.from && k.event===event);
  const keys=Object.keys(h?.shape??{});
  const saved=keys.filter(k=>/^saved(\.|$)/.test(k)).map(k=>observed({saved:e.state.value},k))
    .filter(Number.isSafeInteger).slice(0,3);
  for (const input of hints) {
    add(input);
    if (!saved.length) continue;
    const value=input.event.payload;
    for (const key of keys.filter(k=>/^input(\.|$)/.test(k)).slice(0,4)) {
      if (!Number.isSafeInteger(observed({input:value},key))) continue;
      for (const v of saved) for (const n of [v+1,v,v-1]) {
        if (!Number.isSafeInteger(n)) continue;
        const payload=substitute(value,{[key]:n},["input"]);
        add({...input,event:{...input.event,payload}});
      }
    }
  }
  // A disjunction of matching fields can reject only a simultaneous
  // mismatch. The ordinary seeds may have just one such record, while
  // an ordered trial needs two distinguishable payloads on that path.
  const strings=keys.filter(k=>/^input\./.test(k) && h.shape[k]==="String");
  if (strings.length>1 && seeds.length) for (const n of [1,2]) {
    const {event}=seeds[0], fields=Object.fromEntries(strings.map(k=>[k,k+"-"+n]));
    add({...seeds[0],event:{...event,payload:substitute(event.payload,fields,["input"])}});
  }
  // Prefer a caller payload distinguishable from the answer being saved.
  const overlap=x=>Number(same(x.payload,e.inputs.at(-1).event.payload));
  return [...values.values()].sort((a,b)=>overlap(a)-overlap(b));
}

// Choose noticeably different records ahead of a change to a single
// permission flag. Both payloads still have to pass the full replay.
function alternatives(a,events) {
  const rest=events.filter(b=>!same(a,b));
  if (!a.payload || typeof a.payload!=="object") return rest;
  const shared=b=>Object.keys(a.payload).filter(k=>same(a.payload[k],b.payload?.[k])).length;
  return rest.sort((x,y)=>shared(x)-shared(y));
}

export async function bufferedExamples(plan,p,fresh,claim,examples,explored,bounds,gaps) {
  if (!claim.fifo?.decision) return {};
  const buffered=[], goals=[];
  function decide(frame,input) {
    requireThat(explored.decisions<bounds.decisions,"FIFO decision budget reached");
    explored.decisions++;
    try { return decideEarly(p,frame,input); }
    catch (e) {
      if (!fault(e) && !(e instanceof ContractError)) throw e;
      gaps.add(e.name);
    }
  }
  for (const [example,e] of examples.entries()) {
    requireThat(e.inputs.length+2<=bounds.steps && !e.abandoned &&
      e.inputs.every((i,j)=>i.claimAtMs===undefined && !i.event?.timerId &&
        !i.event?.kind.endsWith("::Expired") && (j===e.inputs.length-1 || !i.event?.kind.endsWith("::UncertainCrash"))),
      "Complex handoff during a FIFO trial");
    const path=[];
    for (const input of e.inputs.slice(0,-1)) {
      const next=decide(path.at(-1)?.frame,input);
      requireThat(next && !next.frame.deferred.length,"No direct prefix for a FIFO trial");
      path.push(next);
    }
    const frame=path.at(-1).frame, finish=e.inputs.at(-1);
    const candidates=new Map(claim.fifo.possible.map(k=>[k,callers(plan,p,k,e,gaps)]));
    for (const {order:[left,right],tags:needed} of pairs(claim,e)) {
      const found=new Map();
      const early=(event,i)=>({event:{...event,eventId:"early-"+i},atMs:frame.now});
      for (const a of candidates.get(left)) {
        if (found.size===needed.length) break;
        const first=decide(frame,early(a,0));
        if (!first?.steps[0].deferred) continue;
        const choices=alternatives(a,candidates.get(right));
        if (left===right && claim.fifo.mixed) choices.push(a);
        for (const b of choices) {
          if (found.size===needed.length) break;
          const second=decide(first.frame,early(b,1));
          if (!second?.steps[0].deferred) continue;
          const last=decide(second.frame,finish);
          if (!last) continue;
          const tag=last.frame.state.tag;
          if (!needed.includes(tag) || found.has(tag)) continue;
          requireThat(explored.stores<bounds.stores,"FIFO store budget reached");
          explored.stores++;
          try {
            const trial=await replayCallers(fresh,claim,e,example,[...path,first,second,last],2);
            check(trial.state.tag===tag,"Different final FIFO destination");
            found.set(tag,trial);
          } catch (err) {
            if (err instanceof RequestMismatch) throw err;
            if (fault(err) || err instanceof ContractError || err instanceof SyntaxError)
              throw new RequestMismatch("Fresh SQLite rejected a buffered history · "+err.message);
            throw err;
          }
        }
      }
      const missing=needed.filter(tag=>!found.has(tag));
      // Even a proof of unreachability cannot replace the last real
      // SQLite trial of an ordered pair.
      requireThat(found.size,"No FIFO witness for "+missing.join(", "));
      for (const tag of needed) {
        if (found.has(tag)) buffered.push(found.get(tag));
        else goals.push({example,order:[left,right],tag});
      }
    }
  }
  return {buffered,...goals.length && excludeDestinations(plan,p,claim,goals,examples)};
}
