// One dispatch can commit a direct decision and a replay together.
// Keep the intermediate state private until the transaction has finished.
import { sameValue as same } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { commitStep } from "./guided-replay.mjs";
import { requireThat } from "./load.mjs";
import { checkCommands, outbox, RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

export function checkEarly(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

export function decideEarly(p,previous,input) {
  const steps=[], states=[], queued=[], entries=[];
  const {frame,observation}=advance(p,previous,input,(before,event,out)=>{
    const replay=event && event!==input.event;
    if (replay && out.deferred) return;
    const deferred=!!out.deferred;
    const ignored=!!event && !deferred && !Object.hasOwn(p.machine.source.states[before].on,event.kind);
    steps.push({phase:!event?"Init":replay?"Replay":"Step",event:event?.kind??"init",
      state:out.nextState.tag,atMs:input.atMs,deferred,ignored});
    states.push(out.nextState);
    entries.push(out.entered);
    queued.push(out.outboxCmds);
  });
  if (frame) return {input,steps,states,queued,frame,observation,entries};
}

// A reply must belong to this live generation. A pump claims the entire
// group, including siblings whose answers have not yet been supplied.
async function handoff(run,frame,{event,atMs},sent) {
  if (!event?.attemptId) return;
  const id=event.attemptId;
  const cmd=frame.pending.find(c=>c.attemptId===id);
  requireThat(cmd && event.claimGen===1 && cmd.kind===event.kind.split("::")[0],"No matching request");
  if (!sent.has(id)) {
    requireThat(frame.timers.every(t=>t.due>frame.now),"Alarm due before handoff");
    for (const c of frame.pending) if (!sent.has(c.attemptId)) {
      requireThat(c.safeUntilMs==null || frame.now<c.safeUntilMs,"Request expired before handoff");
      sent.set(c.attemptId,frame.now);
    }
    try { await run.claim([event]); }
    catch (e) { throw new RequestMismatch(e.message); }
  }
  const delay=atMs-sent.get(id);
  requireThat(delay>=0 && (event.kind.endsWith("::TimedOut") ? delay===cmd.timeoutMs : delay<cmd.timeoutMs),
    "Reply outside this attempt's interval");
  const claim=run.claims.find(c=>c.attemptId===id);
  checkEarly(claim && run.store.ownsClaim(claim),"SQLite lost the live reply claim");
}

// The model numbers currently active timers. SQLite saves a generation
// for the lifetime of the store. Key by the original event object so
// identical names and due times still identify distinct firings.
export function deferredInput(event,fired) {
  const {eventId,...e}=event;
  if (e.timerId) {
    checkEarly(fired.has(event),"Missing deferred timer generation");
    e.timerId=fired.get(event);
  }
  return e;
}

function checkpoint(p,run,step,witness,ledger,expired=0) {
  const {db}=run.store, {input,steps,states,frame,observation}=step;
  const {issued,sent,settled,consumed}=ledger;
  if (input.event?.attemptId) settled.add(input.event.attemptId);
  if (input.event?.eventId) consumed.push(input.event.eventId);
  ledger.revision+=steps.filter(s=>!s.deferred).length;
  const env=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
  const receipts=db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all().map(r=>r.event_id);
  checkEarly(!db.isTransaction && env.ver===ledger.revision && env.schema_ver===p.machine.version &&
    env.is_terminal===Number(observation.done) && env.next_attempt_id===frame.next &&
    same(receipts,consumed) && same(frame.context,run.store.getContext("sample")) &&
    same(frame.state,run.state()) && same(states,witness.states.splice(0)),
    "SQLite saved different decisions, inputs or state");
  const views=Object.fromEntries(Object.entries(p.views).map(([k,view])=>[k,view(run.state())]));
  checkEarly(same(views,observation.views) && same(observation.emits,run.emits.splice(0)),
    "Different committed view or emission");
  const timers=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE status='Active' ORDER BY timer_id").all();
  const inbox=db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(r=>JSON.parse(r.event_json));
  // Caller IDs are kept separately. A queued timer keeps the durable
  // generation from its original dispatch, even across further entries.
  const queued=frame.deferred.map(event=>deferredInput(event,ledger.fired));
  checkEarly(same(timers,frame.timers) && same(inbox,queued),
    "SQLite retained different timers or deferred inputs");
  const rows=checkCommands(run,issued,step);
  checkEarly(same(run.calls.map(c=>[c.attemptId,c.atMs]),[...sent]) && run.claims.length===sent.size+expired,
    "Different handoff order or time");
  const live=new Set(frame.pending.map(c=>c.attemptId));
  for (const {attemptId:id,status} of rows) {
    const expected=settled.has(id) ? "Settled" : !live.has(id) ? "Cancelled" : sent.has(id) ? "Dispatched" : "Pending";
    checkEarly(status===expected,"Different SQLite status for request #"+id);
  }
  ledger.onCommit?.(db);
  const decisions=steps.map((s,i)=>({...s,state:states[i],queued:step.queued[i].map(c=>c.attemptId)}));
  return {input,decisions,state:run.state(),views,inbox,timers,emits:observation.emits,
    attempts:rows.map(({attemptId,status})=>({attemptId,status}))};
}

// On the last alarm only, the worker can commit the decision and
// immediately expire its one new command. Take the ordinary SQLite
// checkpoint between these two commits, before the worker claims it.
// Never give the caller an opportunity to act at this internal point.
async function expiringAlarm(p,run,step,witness,ledger,cmd) {
  const {atMs}=step.input;
  const {attemptId,kind}=cmd;
  const expiry={atMs,event:{kind:kind+"::Expired",attemptId,claimGen:1,payload:{at:atMs}}};
  const after=decideEarly(p,step.frame,expiry);
  requireThat(after?.steps.length===1 && !after.queued.flat().length,"Complex expiry in the timer round");
  let issued;
  witness.beforeClaim=()=>{
    checkEarly(!issued,"Second claim in the timer round");
    issued=checkpoint(p,run,step,witness,ledger);
  };
  let delivered;
  try { delivered=await commitStep(run,{input:step.input,steps:[...step.steps,...after.steps]}); }
  catch (e) { throw new RequestMismatch(e.message); }
  finally { delete witness.beforeClaim; }
  const claim=run.claims.at(-1);
  checkEarly(issued && claim?.attemptId===attemptId && claim.claimGen===1 &&
    !run.calls.some(c=>c.attemptId===attemptId),"Expected expiry without an adapter call");
  const settled=checkpoint(p,run,after,witness,ledger,1);
  return {...issued,input:{...step.input,...delivered},afterPump:settled};
}

export async function replayEarly(p,path,trigger,{observeExpiry=false,onCommit,after,startMs=0,fired=new Map(),restartFile,recovery,claimBefore}={}) {
  const witness={states:[],...restartFile && {dbPath:restartFile,reboots:[]}};
  return scriptedRun(p,async run=>{
    const commits=[], ledger={issued:[],sent:new Map(),settled:new Set(),consumed:[],revision:0,onCommit,fired};
    for (const [i,step] of path.entries()) {
      // Hand off the same read or write at the same instant in both runs,
      // before either of the final two inputs can commit.
      // A single ordinary path has no paired trigger.
      // In a buffered restart, the original worker has already handed
      // off the write when the first caller arrives.
      if (i===recovery?.start) await handoff(run,path[i-1].frame,path.at(-1).input,ledger.sent);
      if (trigger && i===path.length-2) await handoff(run,path[i-1].frame,trigger,ledger.sent);
      else if (i && (!trigger || i<path.length-2)) await handoff(run,path[i-1].frame,step.input,ledger.sent);
      if (i===claimBefore) {
        const frame=path[i-1].frame;
        checkEarly(!trigger && !recovery && !step.input.event?.attemptId && !step.input.event?.timerId &&
          frame.pending.length===1 && !ledger.sent.has(frame.pending[0].attemptId) &&
          frame.now===step.input.atMs,"Expected one queued request before this caller");
        const cmd=frame.pending[0];
        checkEarly(!(await run.pumpAt(frame.now)).length,"Unexpected decision before the caller");
        ledger.sent.set(cmd.attemptId,frame.now);
        const claim=run.claims.at(-1);
        checkEarly(claim?.attemptId===cmd.attemptId && run.store.ownsClaim(claim) &&
          run.calls.at(-1)?.attemptId===cmd.attemptId,"Missing live handoff before the caller");
      }
      const alarm=step.input.event?.timerId;
      // The same pump that fires the timer starts surviving work. Do
      // not invent a separate later claim for a timer-triggered write.
      const [cmd]=step.queued[0];
      if (observeExpiry && !trigger && alarm && i===path.length-1 && step.steps.length===1 &&
          step.queued[0].length===1 && cmd.safeUntilMs!=null && step.input.atMs>=cmd.safeUntilMs &&
          step.frame.pending.length===1 && !step.frame.timers.length && !step.frame.deferred.length) {
        commits.push(await expiringAlarm(p,run,step,witness,ledger,cmd));
        break;
      }
      // On a new boot, recovering a lone abandoned write, firing
      // timers and claiming surviving work share one pump. Only try
      // a single recovery with no other decisions due in that pump.
      const restart=restartFile && step.input.event?.kind.endsWith("::UncertainCrash");
      if (restart) {
        const prior=path[i-1].frame;
        requireThat(!trigger && !witness.reboots.length && prior.pending.length===1 &&
          prior.pending[0].kind===step.input.event.kind.split("::")[0] && !prior.pending[0].readonly &&
          prior.timers.every(t=>t.due>step.input.atMs) && step.frame.timers.every(t=>t.due>step.input.atMs),
          "Complex recovery pump");
      }
      if (alarm || restart) for (const c of step.frame.pending) if (!ledger.sent.has(c.attemptId)) {
        requireThat(c.safeUntilMs==null || step.input.atMs<c.safeUntilMs,"Expiry in the worker round");
        ledger.sent.set(c.attemptId,step.input.atMs);
      }
      if (restart && recovery) witness.beforeClaim=()=>recovery.inspect(run);
      let delivered;
      try { delivered=await commitStep(run,step); }
      catch (e) { throw new RequestMismatch(e.message); }
      finally { if (restart) delete witness.beforeClaim; }
      const actual=alarm ? {...step,input:{...step.input,...delivered}} : step;
      if (alarm) fired.set(step.input.event,delivered.event.timerId);
      commits.push(checkpoint(p,run,actual,witness,ledger));
    }
    if (after) await after(run);
    if (restartFile) checkEarly(witness.reboots.length===1 &&
      run.calls.every(c=>c.boot===(c.attemptId<=witness.reboots[0].attemptId?1:2)) &&
      run.calls.some(c=>c.attemptId===witness.reboots[0].attemptId && c.kind===witness.reboots[0].kind),
      "Different calls across restart");
    return {commits,calls:run.calls.slice(),requests:outbox(run),...restartFile && {reboots:witness.reboots}};
  },{witness,startMs});
}
