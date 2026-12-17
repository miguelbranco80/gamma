// A claim is durable before the adapter runs. Verify the later,
// transactional retirement and failed outbound validation separately.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ContractError,createRunner,sameValue as same,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {fingerprint} from "./batch-probe.mjs";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {outbox,RequestMismatch,snapshot} from "./replay-commands.mjs";
import {fault} from "./source-inputs.mjs";

const id="sample";
const crash=event=>event.kind.endsWith("::UncertainCrash");
const command=c=>({...c,payload:c.payload??null,safeUntilMs:c.safeUntilMs??null});
const stop=new Error("Interrupted after handoff");
function delivered(event) {
  const copy=structuredClone(event);
  if (copy.payload===undefined) delete copy.payload;
  return copy;
}

export function refusedDecision(p,frame,input) {
  const {event,atMs}=input, {state:prior,context,now:fromMs,pending:[cmd]}=frame;
  const {machine:m}=p, {protocol}=m;
  const answer={tag:event.kind.split("::")[1],...event.payload!==undefined && {value:event.payload}};
  if (!crash(event)) protocol.reply(cmd.kind,answer);
  protocol.event(event);
  protocol.exchange(cmd.kind,cmd.payload,context,{tag:answer.tag,value:event.payload});
  let next=frame.next;
  const decision=m.step(prior,event,()=>next++,atMs,context);
  try { protocol.decision(m.version,decision,context); }
  catch (err) {
    if (!(err instanceof ContractError)) throw err;
    const rule=p.checks.failure(err);
    for (const [site,q] of decision.outboxCmds.entries()) {
      try { protocol.command(q,context); }
      catch (e) {
        if (e instanceof ContractError && e.message===err.message && !rule.reply && q.kind===rule.operation)
          return {cmd,input,answer,prior,context,fromMs,rule,decision,site};
        return;
      }
    }
  }
}

function worker(p,dbPath,bootId,now) {
  const m=p.machine, trace=[],emits=[];
  const w={now,trace,emits};
  const store=new SqliteGammaStore({dbPath,bootId,nowMs:()=>w.now,onTrace:x=>trace.push(x)});
  w.store=store;
  const machine={...m,step(prior,event,allocate,atMs,context,...rest) {
    if (w.observed) w.observed.push(["step",structuredClone(prior),delivered(event),atMs,structuredClone(context)]);
    return m.step(prior,event,allocate,atMs,context,...rest);
  },protocol:{...m.protocol,reply(kind,result) {
    m.protocol.reply(kind,result);
    if (w.observed) w.observed.push(["reply",kind,structuredClone(result)]);
  },event(event) {
    m.protocol.event(event);
    if (w.observed) w.observed.push(["event",delivered(event)]);
  },exchange(...args) {
    const result=m.protocol.exchange(...args);
    if (w.observed) {
      const [row]=outbox(w);
      check(store.db.isTransaction && row.status==="Settled","Exchange without transactional retirement");
      w.observed.push(["exchange",...structuredClone(args.slice(0,4))]);
    }
    return result;
  },decision(...args) {
    if (w.observed) w.observed.push(["decision",...structuredClone(args.slice(0,3))]);
    try { return m.protocol.decision(...args); }
    catch (e) { w.failure=e; throw e; }
  }}};
  w.runner=createRunner(machine,store,{execEmit:e=>emits.push(e),async execSend(c) {
    check(!w.call && w.handoff && store.ownsClaim(c) && !store.db.isTransaction,"Unexpected handoff");
    const row=store.db.prepare("SELECT boot_id,lease_until_ms FROM outbox WHERE attempt_id=?").get(c.attemptId);
    check(row.boot_id===bootId && row.lease_until_ms===w.now+store.leaseDurationMs,"Different handoff lease or owner");
    w.call=structuredClone(c);
    w.handedAtMs=w.now;
    w.image=fingerprint(store.db);
    if (w.handoff===stop) throw stop;
    w.now=w.handoff.input.atMs;
    return w.handoff.answer;
  }});
  return w;
}

function saved(w,frame,version) {
  const {store}=w, {db}=store;
  const [row,other]=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON id=instance_id").all();
  const active=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE status='Active' ORDER BY timer_id").all();
  check(!db.isTransaction && !other && row?.id===id && row.ver===version && row.next_attempt_id===frame.next &&
    same(JSON.parse(row.state_json),frame.state) && same(JSON.parse(row.context_json),frame.context) &&
    same(store.getState(id)?.state,frame.state) && same(store.getContext(id),frame.context) &&
    same(active,frame.timers) && !db.prepare("SELECT 1 FROM deferred_inbox").get() &&
    !db.prepare("SELECT 1 FROM outbox WHERE instance_id<>? UNION ALL SELECT 1 FROM timers WHERE instance_id<>?").get(id,id),
    "Wrong persisted reply state, context, timers or owner");
}

function prefix(w,path,p) {
  const ids=[];
  for (const [i,{frame,input,observation}] of path.entries()) {
    w.now=input.atMs;
    const result=i?w.runner.dispatch(id,input.event):w.runner.create(id,input.init);
    if (i) ids.push(input.event.eventId);
    saved(w,frame,i+1);
    const db=w.store.db, row=db.prepare("SELECT schema_ver,machine_name FROM envelopes JOIN machine_owners ON id=instance_id").get();
    check(result.accepted && !result.deferred && !result.duplicate && row.schema_ver===p.machine.version &&
      row.machine_name===p.machine.name && w.trace.length===i+1 && same(w.emits.splice(0),observation.emits) &&
      same(ids,db.prepare("SELECT event_id FROM consumed_events WHERE instance_id=? ORDER BY rowid").all(id).map(x=>x.event_id)) &&
      same(outbox(w),frame.pending.map(c=>({...command(c),claimGen:0,status:"Pending"}))),
      "Different fresh prefix, command or receipts");
  }
}

// Only the outbox reservation may change during claim acquisition. A
// clean rollback alone would miss a timer lost before the adapter ran.
function otherRows(w) {
  const [envelopes,,...rest]=snapshot(w);
  return [envelopes,...rest];
}

async function rejected(w,p,t,interrupt=false) {
  const {runner,store}=w, {db}=store;
  const {cmd,rule,input:{event,atMs},prior,context,decision,answer}=t;
  const synthetic=crash(event) && !interrupt;
  const claim={...command(cmd),instanceId:id,claimGen:event.claimGen};
  const before=w.trace.length, durable=otherRows(w);
  w.handoff=synthetic?undefined:interrupt?stop:t;
  w.failure=undefined;
  w.observed=[];
  if (synthetic) { w.now=atMs; w.image=fingerprint(db); }
  let error;
  try { await runner.pump(id); } catch (e) { error=e; }
  const after=fingerprint(db);
  check(!db.isTransaction && w.image===after && same(durable,otherRows(w)) &&
    w.trace.length===before && !w.emits.length &&
    (synthetic?!w.call:same(w.call,claim) && store.ownsClaim(claim)) &&
    same(outbox(w),[{...command(cmd),claimGen:event.claimGen,status:"Dispatched"}]),
    "Failed reply changed the claim, database or observations");
  if (interrupt) check(error===stop && !w.observed.length,"Did not stop at the write adapter");
  else check(error instanceof ContractError && error===w.failure && same(p.checks.failure(error),rule) &&
    same(w.observed,[...synthetic?[]:[["reply",cmd.kind,answer]],["event",event],
      ["exchange",cmd.kind,cmd.payload,context,{tag:answer.tag,value:event.payload}],
      ["step",prior,event,atMs,context],["decision",p.machine.version,decision,context]]),
    "SQLite did not admit, execute and refuse the same reply");
  delete w.observed;
  return {claim,image:w.image,after,...!synthetic && {handedAtMs:w.handedAtMs}};
}

// The model at a different clock can fail earlier in evaluation. That
// is no basis for expecting the original guard to run a second time.
function retryAt(p,frame,event,atMs) {
  try { return refusedDecision(p,frame,{event,atMs}); }
  catch (e) { if (!fault(e) && !(e instanceof ContractError)) throw e; }
}

async function reopen(w,p,fresh,frame,t,before) {
  const {store,runner}=w, {claim,image}=before, {db}=store;
  const {instanceId,attemptId,claimGen,kind,readonly}=claim;
  const abandoned=[{instanceId,attemptId,claimGen,kind,readonly}];
  check(fingerprint(db)===image && same(store.findAbandonedDispatched(id,w.now),abandoned) &&
    runner.wake(id).reason==="abandoned_dispatched","Different claim or wake after reopening");
  const old=t.input.event;
  if (crash(old)) {
    const refusal=await rejected(w,fresh,t);
    const atMs=Math.max(w.now+1,...frame.timers.map(t=>t.due));
    const retry=retryAt(p,frame,old,atMs);
    check(refusal.image===image,"Changed recovery after interruption");
    if (!retry) return {kind:"retry-open",atMs};
    const later=await rejected(w,fresh,retry);
    check(later.image===image && runner.wake(id).reason==="abandoned_dispatched","Lost blocked recovery");
    return {kind:"interrupted",atMs,rule:retry.rule,after:later.after};
  }
  if (readonly) {
    if (frame.timers.some(a=>a.due<=w.now)) return {kind:"timer-due",atMs:w.now};
    const event={...old,claimGen:claimGen+1};
    const atMs=w.now+(old.kind.endsWith("::TimedOut")?claim.timeoutMs:0);
    const retry=retryAt(p,frame,event,atMs);
    if (!retry) return {kind:"retry-open",atMs};
    const later=await rejected(w,fresh,retry);
    const stale=store.dispatchEvent(fresh.machine,id,old);
    check(stale.duplicate && !stale.accepted && !w.trace.length && later.after===fingerprint(db),
      "Old read generation affected a new claim");
    return {kind:"reissued",atMs,rule:retry.rule,...later,duplicate:true};
  }
  // A write recovers through a different event. Stop any new attempt
  // at its own handoff, without assigning it a reply.
  const event={kind:kind+"::UncertainCrash",attemptId,claimGen,payload:{attemptId}};
  let move;
  try { move=decideEarly(p,frame,{atMs:w.now,event}); }
  catch (e) { if (!fault(e) && !(e instanceof ContractError)) throw e; }
  if (!move || move.steps.length!==1 || move.frame.pending.length>1 || move.frame.timers.some(a=>a.due<=w.now) ||
      move.frame.pending.some(q=>q.safeUntilMs!=null && q.safeUntilMs<=w.now))
    return {kind:"separate-recovery",atMs:w.now};
  const [queued]=move.frame.pending;
  let stats,error;
  w.handoff=stop;
  try { stats=await runner.pump(id); } catch (e) { error=e; }
  const next=queued?[{...command(queued),claimGen:1,status:"Dispatched"}]:[];
  check(queued ? error===stop && queued.attemptId===frame.next &&
    same(w.call,{...command(queued),instanceId:id,claimGen:1}) : stats?.abandonedRecovered===1 && !w.call,
    "Different handoff after write recovery");
  check(w.trace.length===1 && w.trace[0].eventKind===event.kind &&
    same(runner.getState(id).state,move.frame.state) && same(w.emits,move.observation.emits) &&
    same(outbox(w),[{...command(t.cmd),claimGen,status:"Settled"},...next]),"Different write recovery");
  return {kind:"recovered",atMs:w.now,state:move.frame.state,...w.call && {retry:w.call}};
}

export async function blockedReplay(p,fresh,path,t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-claim-")), dbPath=join(dir,"claim.db");
  let w;
  try {
    w=worker(fresh,dbPath,"first",0);
    prefix(w,path,p);
    const before=await rejected(w,fresh,t,crash(t.input.event));
    check(before.handedAtMs===t.fromMs,"Wrong handoff clock");
    const now=w.now+1;
    w.store.close();
    w=worker(fresh,dbPath,"second",now);
    const reopened=await reopen(w,p,fresh,path.at(-1).frame,t,before);
    const final=fingerprint(w.store.db);
    w.store.close();
    w=undefined;
    const db=new DatabaseSync(dbPath,{readOnly:true});
    try { check(fingerprint(db)===final,"Different data after closing the second worker"); }
    finally { db.close(); }
    return {...before,reopened,final};
  } catch (e) {
    if (e instanceof RequestMismatch) throw e;
    throw new RequestMismatch("Different fresh reply execution · "+e.message);
  } finally { w?.store.close(); rmSync(dir,{recursive:true,force:true}); }
}
