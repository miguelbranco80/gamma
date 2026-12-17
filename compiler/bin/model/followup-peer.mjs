// An assigned local call is neither a remote outbox row nor a reply.
// A task history ends at assignment. Only the linked store can deliver
// a Writer's answer and resume the first caller in a Writer history.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {observing} from "./followup-replay.mjs";
import {option,requireThat} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {load} from "./recovery.mjs";
import {replay} from "./recurrence-store.mjs";
import {peerFailure,replayPeerTask} from "./remote-peer-check.mjs";
import {replayPeerWriter} from "./remote-peer-writer.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";

// Replay supplies only adapter results. Every ticket, durable subject
// and batch number is allocated by the store from an empty database.
function caller(path) {
  return path.map((step,i)=>{
    if (!i) return step;
    const {event}=step.input, [cmd,...others]=path[i-1].frame.pending;
    requireThat(cmd && !others.length && cmd.attemptId===event.attemptId && event.claimGen===1 &&
      event.kind.startsWith(cmd.kind+"::") && !/::(UncertainCrash|Expired)$/.test(event.kind),
      "Need sequential caller claims before assignment");
    const reply={tag:event.kind.split("::")[1],...event.payload!==undefined && {value:event.payload}};
    return {...step,reply};
  });
}

// Task decision examples end at an unassigned call. Repeat that prefix
// through the real flush and observe the exact Writer initializer, queue
// and first request. No universal admission of the Writer is inferred.
async function assign(task,writer,fresh,path,e) {
  const {id:owner,waiting}=e.caller, {operation,subject:head,attemptId}=waiting;
  const prefix=caller(path), batch=JSON.stringify(["writer",operation,1]), tail=option();
  const queue={operation,head,tail}, input={atMs:e.inputs.at(-1).atMs,init:{batch,head,tail}};
  const inputs=[],launch=[],expected=[],seen=[];
  function watch(m,calls) {
    return {...m,protocol:{...m.protocol,decision(...args) {
      const result=m.protocol.decision(...args);
      calls.push(structuredClone(args));
      return result;
    }}};
  }
  const offered=queuedWriter({...writer,machine:watch(writer.machine,expected)},queue);
  const first=directReplyStep(offered,undefined,input,new Set());
  requireThat(first?.frame.pending.length===1 && !first.observation.done && !first.observation.transfers.length &&
    !first.observation.emits.length,"No single Writer request from this subject");
  const machine=watch(observingInputs(fresh.machine,launch),seen);
  const p={...task,machine:observingInputs(task.machine,inputs),writer:{...fresh,machine}};
  const target={path:[first],checkpoint:{clock:true}};
  try {
    const {id,rows}=await replay(p,prefix,target,undefined,owner);
    const [row]=rows;
    check(same(inputs,e.inputs) && same(launch,[input]) && seen.length===1 && same(seen,expected) && id===batch &&
      rows.length===1 && row.seq===1 && row.caller===owner && row.attempt_id===attemptId &&
      row.operation===operation && row.batch===batch && row.wait_tag===e.state.tag && row.answer_json===null &&
      same(JSON.parse(row.subject_json),head),"Different subject or assignment in fresh SQLite");
    return {owner,batch,wait:row.wait_tag,queue,state:first.frame.state,request:first.frame.pending[0]};
  } catch (e) { peerFailure(e); }
}

export async function followupPeer(compiler,file,p,fresh,peerFile) {
  const {local}=await load(compiler,file,false,peerFile);
  const {role}=p.machine.local, writer=role==="writer", other=local[writer?"task":"writer"];
  const partner=await enforcedProgram(compiler,other.file);
  const ordinary=await enforcedProgram(compiler,other.file,partner);
  const {operation,reply,selection}=local, {key}=writer?partner:p;
  const peer={role,operation,reply,selection,task:local.task.compiled,writer:local.writer.compiled,...key && {key}};
  requireThat(peer[role]===p.info.digest && ordinary.info.digest===other.compiled &&
    same(p.machine.local,fresh.machine.local),"Different paired follow-up build");
  return {peer,async run(observed,path,row,example) {
    const {claim}=row, {target}=example;
    if (!writer) {
      const bound={...observed,replayWriter:ordinary.machine,info:{...observed.info,local}};
      const actual=await replayPeerTask(bound,path,claim,target);
      const handoff=actual.caller.waiting && await assign({...observed,local},partner,ordinary,path,actual);
      return {actual,handoff};
    }
    const callers=example.assigned.map(a=>{
      const prefix=[];
      for (const input of structuredClone(a.inputs)) {
        const step=directReplyStep(partner,prefix.at(-1)?.frame,input,new Set());
        requireThat(step,"Missing direct caller step");
        prefix.push(step);
      }
      return caller(prefix);
    });
    const expected=[],seen=[];
    if (example.resumed) {
      // Predict the nested decision on the actual first subject. The
      // paired replay then checks atomic delivery, owner and answer.
      const last=path.at(-1), prior=callers[0].at(-1).frame;
      const [answer]=last.observation.transfers;
      check(answer?.kind==="reply" && answer.operation===operation && same(answer.subject,prior.waiting.subject) &&
        same(answer.value,last.input.event.payload),"Different proposed answer for the first caller");
      const result={tag:reply.split("::")[1],value:answer.value};
      p.machine.protocol.exchange(operation,answer.subject,last.frame.context,result);
      const input={atMs:last.input.atMs,event:{kind:reply,payload:answer.value}};
      expected.push(["exchange",operation,answer.subject,prior.context,result],["event",input.event]);
      const resume=directReplyStep({...partner,machine:observing(partner.machine,expected)},prior,input,new Set());
      requireThat(resume?.observation.done && !resume.frame.pending.length && !resume.frame.timers.length &&
        !resume.observation.transfers.length && !resume.observation.emits.length,"No complete nested caller decision");
      last.resume=resume;
    }
    const machine=observing(ordinary.machine,seen,true);
    const actual=await replayPeerWriter({...ordinary,machine,writer:observed,local},callers,path,claim,target);
    // The task's validator uses the original caller context. A local
    // exchange without an answer is only a queue read before delivery.
    const at=seen.findIndex(([phase,op,,,result])=>phase==="exchange" && op===operation && result);
    check(same(at<0?[]:seen.slice(at),expected),"Different nested caller validation in SQLite");
    return {actual};
  }};
}
