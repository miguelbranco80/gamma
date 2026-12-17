// Start from ordinary caller decisions and an assigned Writer. The pump
// supplies the real attempted reply. Compare the entire store *after*
// claiming the external request, immediately before processing the answer.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ContractError,createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {hash,same} from "./load.mjs";
import {contains} from "./recover-local.mjs";
import {replay} from "./recurrence-store.mjs";

const tables=["envelopes","outbox","timers","deferred_inbox","machine_owners","consumed_events",
  "runtime_requirements","sqlite_sequence","local_binding","local_calls"];
const stamp=x=>hash(JSON.stringify(x));
const refusal="Writer completion disagrees with remaining calls";

function snapshot(db) {
  const found=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name);
  check(same(found.sort(),[...tables].sort()),"Unexpected store table");
  return Object.fromEntries(tables.map(t=>[t,db.prepare("SELECT * FROM "+t+" ORDER BY rowid").all()]));
}

function instance(db,id,frame,version,terminal) {
  const r=db.prepare("SELECT * FROM envelopes WHERE id=?").get(id);
  check(r?.ver===version && r.is_terminal===Number(terminal) && r.next_attempt_id===frame.next &&
    same(JSON.parse(r.state_json),frame.state) && same(JSON.parse(r.context_json),frame.context),
    "Unexpected Writer or caller snapshot");
}

function request(image,claim) {
  const q=image.outbox.find(r=>r.instance_id===claim.instanceId && r.attempt_id===claim.attemptId);
  check(q && q.kind===claim.kind && q.status==="Dispatched" && q.claim_gen===1 && q.readonly===+claim.readonly &&
    q.timeout_ms===claim.timeoutMs && q.safe_until_ms===claim.safeUntilMs &&
    same(JSON.parse(q.payload_json),claim.payload),"Writer dispatch changed in SQLite");
  return q;
}

async function drive(p,paths,ex,initial,moves,dbPath) {
  const {assigned,trace}=ex.assignment;
  const {id,now,trace:actual}=await replay(p,paths[0],{path:[initial],checkpoint:{dbPath,clock:true}},
    paths[1],assigned[0].owner);
  check(id===ex.input.init.batch && now===ex.input.atMs && stamp(actual)===stamp(trace),"Changed assigned prefix");
  const events=[], steps=[], answers=new Map();
  const store=new SqliteGammaStore({dbPath,bootId:"completion",enforceClockOrder:true,
    nowMs:()=>now,onTrace:t=>events.push(t)});
  const {db}=store;
  let round, end;
  function committed(frame,version) {
    instance(db,id,frame,version,p.writer.machine.terminalTags.has(frame.state.tag));
    const rows=db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
    check(rows.length===assigned.length,"Different number of assigned calls");
    for (const [i,{owner,subject,attemptId}] of assigned.entries()) {
      const row=rows[i], resumed=answers.get(owner), path=paths[i], before=path.at(-1).frame;
      check(row.seq===i+1 && row.caller===owner && row.batch===id && row.wait_tag===before.state.tag &&
        row.operation===p.local.operation && row.attempt_id===attemptId && same(JSON.parse(row.subject_json),subject) &&
        (resumed ? row.answer_json!==null && same(JSON.parse(row.answer_json),resumed.value) : row.answer_json===null),
        "Different caller, assigned subject or recorded answer");
      const expected=resumed?.frame??before;
      instance(db,owner,expected,path.length+Number(!!resumed),p.machine.terminalTags.has(expected.state.tag));
    }
  }
  try {
    store.linkWriter(p.machine,p.writer.machine,(subject,value)=>{
      const {move,claim}=round,expected=move.resume;
      check(round.before && !round.verified && expected && same(subject,assigned[answers.size]?.subject) &&
        same(subject,expected.subject) && contains(claim.payload,subject) && same(value,move.reply.value),
        "The test verifier requires an echo for the assigned subject");
      // This callback runs inside the transaction. Even the private
      // proposed Writer state must agree before we can report a rollback.
      check(db.isTransaction,"Evidence check outside the transaction");
      instance(db,id,move.frame,steps.length+2,move.done);
      round.verified=true;
      return true;
    });
    const worker=createRunner(p.writer.machine,store,{
      execEmit(){check(false,"Unexpected Writer emission");},
      async execSend(claim){
        check(!round.before && same(claim,round.claim),"Changed Writer adapter request");
        committed(steps.length ? moves[steps.length-1].frame : initial.frame,steps.length+1);
        round.before=snapshot(db);
        const row=request(round.before,claim);
        check(row.boot_id===store.bootId && row.lease_until_ms===now+store.leaseDurationMs,
          "Unexpected handoff lease");
        return structuredClone(round.move.reply);
      }
    });
    committed(initial.frame,1);
    for (const [i,move] of moves.entries()) {
      events.length=0;
      const claim={...move.cmd,instanceId:id,claimGen:1,safeUntilMs:move.cmd.safeUntilMs??null};
      round={move,claim,verified:false};
      let error;
      try { await worker.pump(id); } catch (e) { error=e; }
      check(round.before && round.verified===!!(move.resume && !move.guard),"Missing Writer handoff or verification");
      const before=assigned.length-answers.size;
      const blocked=!!move.guard || move.done!==(move.left===0);
      const step={from:move.from,line:move.line,request:claim,reply:move.reply,proposed:move.frame.state.tag,
        terminal:move.done,...move.resume && {for:move.resume.owner},before,proposedRemaining:move.left};
      if (blocked) {
        check(i===moves.length-1 && (move.guard ? error instanceof ContractError && error.message===move.guard.error :
          error?.message===refusal),"Expected the Writer decision to fail for the predicted reason");
        check(events.length===0 && !db.isTransaction && same(snapshot(db),round.before),
          "Rejected Writer completion failed to roll back every row");
        steps.push({...step,error:error.message,...move.guard && {guard:move.guard.name},remaining:before});
      } else {
        check(!error,"Writer replay failed. "+(error?.message??""));
        const expected=[[id,move.cmd.kind+"::"+move.reply.tag,move.frame.state.tag]];
        if (move.resume) {
          expected.unshift([move.resume.owner,p.local.reply,move.resume.frame.state.tag]);
          answers.set(move.resume.owner,move.resume);
        }
        check(events.every(t=>t.phase==="Step" && !t.deferred && t.nowMs===now) &&
          same(events.map(t=>[t.instanceId,t.eventKind,t.stateTag]),expected),"Changed Writer or nested caller trace");
        const final=db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(id,claim.attemptId);
        check(final && same({...final},{...request(round.before,claim),status:"Settled"}),"Writer claim did not settle");
        committed(move.frame,i+2);
        check(assigned.length-answers.size===move.left,"Wrong durable queue length");
        steps.push({...step,remaining:move.left});
      }
    }
    end=snapshot(db);
  } finally { store.close(); }
  const cold=new DatabaseSync(dbPath,{readOnly:true});
  try { check(same(snapshot(cold),end),"Writer outcome changed after reopening"); }
  finally { cold.close(); }
  const last=steps.at(-1);
  return {batch:id,atMs:now,callers:assigned.map(a=>a.owner),steps,
    result:last.error?"blocked":"finished",remaining:last.remaining,stored:stamp(end),
    ...last.error && {afterClaim:stamp(round.before)}};
}

export async function replayCompletion(p,paths,ex,initial,moves) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-completion-"));
  try { return await drive(p,paths,ex,initial,moves,join(dir,"finish.db")); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
