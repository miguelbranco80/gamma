// Reconstruct the entire queue for each example. Only the bound store
// starts a Writer or resumes a task. A simulated verifier accepts one
// echoed answer for the head actually present in the remote request.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {createRunner,sameValue as same,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {fingerprint} from "./batch-probe.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {contains} from "./recover-local.mjs";
import {replay} from "./recurrence-store.mjs";
import {checkDecision,checkRemotePeerExample,observePeer,peerFailure} from "./remote-peer-check.mjs";

const hold=new Error("Stop with a durable handoff");
const claimFor=(cmd,id)=>({...cmd,instanceId:id,claimGen:1,safeUntilMs:cmd.safeUntilMs??null});

function envelope(db,id,m,frame,version) {
  const row=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id WHERE id=?").get(id);
  check(row?.machine_name===m.name && row.schema_ver===m.version && row.ver===version &&
    row.is_terminal===Number(m.terminalTags.has(frame.state.tag)) && row.next_attempt_id===frame.next &&
    row.last_decision_ms===frame.now && same(JSON.parse(row.state_json),frame.state) &&
    same(JSON.parse(row.context_json),frame.context),"Different paired SQLite state, owner or version");
}

// Only a single outstanding request is used here. Re-read old retired
// attempts too, including their original payloads and generations.
function requests(db,id,commands,settled,dispatched) {
  const rows=db.prepare("SELECT * FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id);
  check(rows.length===commands.length,"Different paired outbox length");
  return rows.map((r,i)=>{
    const status=i<settled?"Settled":dispatched?"Dispatched":"Pending";
    const actual={attemptId:r.attempt_id,kind:r.kind,readonly:!!r.readonly,payload:JSON.parse(r.payload_json),
      timeoutMs:r.timeout_ms,safeUntilMs:r.safe_until_ms};
    const cmd=commands[i];
    check([0,1].includes(r.readonly) && same(actual,{...cmd,safeUntilMs:cmd.safeUntilMs??null}) &&
      r.status===status && r.claim_gen===Number(status!=="Pending"),"Changed paired request or retirement");
    return {...actual,status,claimGen:r.claim_gen};
  });
}

function cold(file,image) {
  const db=new DatabaseSync(file,{readOnly:true});
  try { check(fingerprint(db)===image,"Different committed Writer image on an independent connection"); }
  finally { db.close(); }
}

async function drive(p,paths,path,claim,target,dbPath) {
  const {local}=p, [initial]=path, calls=[], taskInputs=[], nested=[], inputs=[];
  const writer=observePeer(p.writer,calls), task=observePeer(p,nested);
  writer.machine=observingInputs(writer.machine,inputs);
  task.machine=observingInputs(task.machine,taskInputs);
  const tickets=paths.map((path,i)=>p.key?path[0].input.init[p.key]:"caller-"+(i+1));
  const {id,now:start}=await replay({...task,writer},paths[0],{path:[initial],checkpoint:{dbPath,clock:true}},paths[1],tickets[0]);
  check(same(inputs,[initial.input]) && same(taskInputs,paths.flatMap(path=>path.map(s=>s.input))) &&
    id===initial.input.init.batch && start===initial.input.atMs,"Different actual caller inputs or assignment");
  nested.length=0;
  const assigned=paths.map((path,i)=>{
    const {attemptId,subject,operation}=path.at(-1).frame.waiting;
    return {owner:tickets[i],attemptId,subject,operation,inputs:path.map(s=>s.input)};
  });
  const events=[], reboots=[];
  let store,runner,round,now=start,boot=0;

  function open() {
    store=new SqliteGammaStore({dbPath,bootId:"writer-"+(++boot),enforceClockOrder:true,
      nowMs:()=>now,onTrace:t=>events.push(t)});
    const {db}=store;
    store.linkWriter(task.machine,writer.machine,(subject,value)=>{
      const {resume}=round.move;
      check(db.isTransaction && !round.verified && round.before && resume && same(subject,assigned[0].subject) &&
        contains(round.claim.payload,subject) && same(value,round.move.input.event.payload),
        "The test verifier needs an exact answer for the outstanding subject");
      // Neither the new Writer state nor the nested caller may already
      // be visible to a different reader in the middle of verification.
      cold(dbPath,round.before);
      round.verified=true;
      return true;
    });
    runner=createRunner(writer.machine,store,{
      execEmit(){check(false,"Unexpected Writer emission");},
      async execSend(claim) {
        check(round && !round.before && same(claim,round.claim) && store.ownsClaim(claim),
          "Different or repeated Writer adapter handoff");
        const row=db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(id,claim.attemptId);
        check(!db.isTransaction && row?.status==="Dispatched" && row.boot_id===store.bootId &&
          row.lease_until_ms===now+store.leaseDurationMs && row.claim_gen===1 &&
          row.kind===claim.kind && same(JSON.parse(row.payload_json),claim.payload) &&
          row.readonly===+claim.readonly && row.timeout_ms===claim.timeoutMs && row.safe_until_ms===claim.safeUntilMs,
          "Different durable Writer handoff");
        round.before=fingerprint(db);
        round.handoffAtMs=now;
        if (round.hold) throw hold;
        const {event,atMs}=round.move.input, tag=event.kind.split("::")[1];
        check(atMs===now+(tag==="TimedOut"?claim.timeoutMs:0),"Changed Writer reply time");
        now=atMs;
        return {tag,...event.payload!==undefined && {value:structuredClone(event.payload)}};
      },
    });
  }

  function committed(i,dispatched=false) {
    const {db}=store, {frame,resume,observation}=path[i];
    const rows=db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
    check(!db.isTransaction && rows.length===assigned.length &&
      db.prepare("SELECT COUNT(*) AS n FROM envelopes").get().n===assigned.length+1 &&
      !db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get(),"Unexpected joint work at commit");
    for (const [j,{owner,operation,subject,attemptId}] of assigned.entries()) {
      const row=rows[j], before=paths[j].at(-1).frame, after=j===0 && resume;
      check(row.seq===j+1 && row.caller===owner && row.batch===id && row.wait_tag===before.state.tag &&
        row.operation===operation && row.attempt_id===attemptId && same(JSON.parse(row.subject_json),subject) &&
        (after ? row.answer_json!==null && same(JSON.parse(row.answer_json),resume.input.event.payload) :
          row.answer_json===null),"Different assigned ticket, subject or nested answer");
      envelope(db,owner,p.machine,after?resume.frame:before,paths[j].length+Number(!!after));
      const commands=paths[j].slice(0,-1).flatMap(s=>s.frame.pending);
      requests(db,owner,commands,commands.length,false);
    }
    envelope(db,id,writer.machine,frame,i+1);
    const commands=path.slice(0,i+1).flatMap(s=>s.queued[0]);
    const history=requests(db,id,commands,i,dispatched);
    const timers=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE instance_id=? AND status='Active' ORDER BY timer_id").all(id);
    const state=store.getState(id).state, context=store.getContext(id);
    const views=Object.fromEntries(Object.entries(writer.views).map(([k,view])=>[k,view(state)]));
    check(same(state,frame.state) && same(context,frame.context) && same(views,observation.views) &&
      same(timers,frame.timers),"Different Writer state, view or timer at commit");
    return {state,context,views,terminal:writer.machine.terminalTags.has(state.tag),timers,history};
  }

  async function pump(cmd,move,interrupt) {
    round={claim:cmd && claimFor(cmd,id),move,hold:interrupt};
    let stopped=false;
    try { await runner.pump(id); }
    catch (e) { if (e!==hold) throw e; stopped=true; }
    check(!!round.before===!!cmd && stopped===!!(cmd && interrupt),"Missing handoff from the Writer pump");
  }

  let end,image,schedule;
  try {
    open();
    committed(0);
    for (let i=1;i<path.length;i++) {
      const before=path[i-1].frame, move=path[i], {event}=move.input, {resume}=move;
      const [cmd]=before.pending, crash=event.kind.endsWith("::UncertainCrash");
      events.length=0;
      await pump(cmd,move,crash);
      schedule={beforeTimers:before.timers,nextAttemptId:before.next,handoffAtMs:round.handoffAtMs};
      if (crash) {
        check(!cmd.readonly && !events.length && calls.length===i-1 && store.ownsClaim(round.claim),
          "Expected a suspended durable Writer write");
        reboots.push({attemptId:cmd.attemptId,kind:cmd.kind,atMs:now,boot});
        store.close();
        cold(dbPath,round.before);
        open();
        // Recovery of an abandoned write and the next claim share a
        // pump. Stop after handoff, without inventing another response.
        await pump(move.frame.pending[0],move,true);
      }
      const expected=[[id,event.kind,move.frame.state.tag]];
      if (resume) {
        expected.unshift([tickets[0],local.reply,resume.frame.state.tag]);
        check(nested.length===1,"Missing local delivery on a committed reply");
        checkDecision(nested[0],paths[0].at(-1).frame,resume);
      }
      check(calls.length===i && nested.length===Number(!!resume) && !!round.verified===!!resume &&
        events.every(t=>!t.deferred && t.phase==="Step" && t.nowMs===now) &&
        same(events.map(t=>[t.instanceId,t.eventKind,t.stateTag]),expected),"Different joint decision sequence");
      checkDecision(calls.at(-1),before,move);
      end=committed(i,crash);
    }
    image=fingerprint(store.db);
  } finally { store?.close(); }
  cold(dbPath,image);
  const {history,...actual}=end, {input,prior,out}=calls.at(-1), c=claim.cells[target.i];
  const source=history.find(r=>r.attemptId===input.event.attemptId);
  const request=history.find(r=>r.attemptId===out.outboxCmds[0]?.attemptId);
  const resumed=nested[0] && {owner:assigned[0].owner,attemptId:assigned[0].attemptId,event:local.reply,
    answer:nested[0].input.event.payload,state:nested[0].out.nextState};
  const e={target,index:c.index,inputs,prior,entered:out.entered,...actual,source,...request && {request},reboots,schedule,
    bound:local.task.compiled,assigned,...resumed && {resumed}};
  check(same(inputs,path.map(s=>s.input)) && out.outboxCmds.length===Number(!!c.queue),"Different Writer path");
  checkRemotePeerExample(claim,e,p.writer.info.digest);
  return e;
}

export async function replayPeerWriter(p,paths,path,claim,target) {
  check(same(eventBoundary(p.writer,true).boundary,claim.boundary) &&
    p.local.task.compiled===p.info.digest,"Different assigned handler or task");
  const dir=mkdtempSync(join(tmpdir(),"gamma-remote-peer-"));
  try { return await drive(p,paths,path,claim,target,join(dir,"pair.db")); }
  catch (e) { peerFailure(e); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
