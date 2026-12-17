// Select the checked local counterpart once per review. Only remote
// answers can be scripted. A caller history stops before fulfillment.
// Writer histories start at queues actually created by those callers.
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {writerCallers} from "./guard-writer.mjs";
import {option,requireThat,same} from "./load.mjs";
import {contains,Unsupported} from "./recover-local.mjs";
import {answers} from "./recovery.mjs";
import {replay} from "./recurrence-store.mjs";
import {remoteBounds as bounds,remoteExamples,remoteTargets} from "./remote-examples.mjs";
import {matchesRemote} from "./remote-replay.mjs";
import {peerFailure,replayPeerTask} from "./remote-peer-check.mjs";
import {peerRule} from "./remote-peer-proof.mjs";
import {replayPeerWriter} from "./remote-peer-writer.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {distinct} from "./sample-values.mjs";
import {beforeHandoff} from "./scripted-peer.mjs";
import {fault,rebootInputs,valid} from "./source-inputs.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";

export {checkRemotePeerExample} from "./remote-peer-check.mjs";

const full=stats=>stats.decisions>=bounds.decisions || stats.stores>=bounds.stores;
const rejected=e=>fault(e) || e instanceof ContractError || e instanceof Unsupported;
const loss=input=>input.event.kind.endsWith("::UncertainCrash");

// Try typed echoes of the assignment, and raw remote replies too. If a
// receipt disagrees with the subject the Writer can legitimately retry
// without offering that value to a local verifier at all.
function candidates(p,frame,queue,caller,gaps) {
  const [cmd]=frame.pending, {kind,attemptId}=cmd, extra=[];
  const choices=[];
  try {
    const replies=answers(p.writer,cmd,frame.context,gaps,queue,caller,extra);
    for (const {tag,value} of [...replies,...extra]) {
      const atMs=frame.now+(tag==="TimedOut"?cmd.timeoutMs:0);
      choices.push({atMs,event:{kind:kind+"::"+tag,attemptId,claimGen:1,...value!==undefined && {payload:value}}});
    }
  } catch (e) { if (!rejected(e)) throw e; }
  for (const tag of Object.keys(p.writer.layout.operations[kind].replies)) {
    const event=kind+"::"+tag;
    choices.push(...rebootInputs(p.writer,{event,fields:{now:frame.now}},frame,gaps));
  }
  return distinct(choices);
}

function propose(p,batch,frame,input,gaps,stats) {
  const {w,queue,paths}=batch, [cmd]=frame.pending, {event}=input;
  if (input.atMs>bounds.elapsedMs || !valid(w,input) || event.kind.endsWith("::Expired") ||
    cmd.safeUntilMs!=null && frame.now>=cmd.safeUntilMs ||
    !Object.hasOwn(w.machine.source.states[frame.state.tag].on,event.kind)) return;
  try {
    stats.decisions++;
    const tag=event.kind.split("::")[1];
    const reply={tag,...event.payload!==undefined && {value:event.payload}};
    if (!loss(input)) w.machine.protocol.reply(cmd.kind,reply);
    w.machine.protocol.exchange(cmd.kind,cmd.payload,frame.context,reply,queue);
    const move=directReplyStep(w,frame,input,gaps);
    if (!move || move.frame.waiting || move.observation.emits.length || move.frame.pending.length>1 ||
        move.observation.transfers.length>1 || move.frame.deferred.length) return;
    const [transfer]=move.observation.transfers;
    if (move.observation.done!==(paths.length===Number(!!transfer))) {
      gaps.add("Writer completion would disagree with its remaining calls");
      return;
    }
    if (transfer) {
      const {operation,reply}=p.local, prior=paths[0].at(-1).frame;
      if (transfer.kind!=="reply" || transfer.operation!==operation || !same(transfer.subject,queue.head) ||
          !contains(cmd.payload,queue.head) || !same(transfer.value,event.payload)) {
        gaps.add("Need an echoed reply on the actual assigned subject");
        return;
      }
      const answer={tag:reply.split("::")[1],value:transfer.value};
      w.machine.protocol.exchange(operation,queue.head,frame.context,answer);
      p.machine.protocol.exchange(operation,queue.head,prior.context,answer);
      if (full(stats)) return;
      stats.decisions++;
      // This predicts the nested decision only. The store itself must
      // trigger it on the right ticket, with the same input and result.
      const resume=directReplyStep(p,prior,{atMs:input.atMs,event:{kind:reply,payload:transfer.value}},gaps);
      if (!resume?.observation.done || resume.frame.pending.length || resume.frame.timers.length ||
          resume.observation.transfers.length || resume.observation.emits.length) return;
      move.resume=resume;
    }
    if (loss(input) && (move.frame.timers.length || move.frame.pending.some(c=>c.safeUntilMs!=null))) return;
    return move;
  } catch (e) {
    if (!rejected(e)) throw e;
    gaps.add(e.message.slice(0,100));
  }
}

async function writerExamples(p,fresh,batches,claim,stats,gaps) {
  const targets=remoteTargets(claim), found=new Map();
  requireThat(targets.length && targets.length<=bounds.goals,"Too many assigned reply cases");
  for (const batch of batches) {
    const {paths,queue,initial}=batch;
    const caller={machine:p.machine,context:paths[0].at(-1).frame.context};
    const todo=[[initial]], seen=new Set();
    for (const path of todo) {
      const {frame}=path.at(-1), [cmd]=frame.pending;
      const key=JSON.stringify([frame.state,cmd.kind,cmd.payload,cmd.timeoutMs,cmd.safeUntilMs]);
      if (seen.has(key)) continue;
      seen.add(key);
      const next=[];
      for (const input of candidates(p,frame,queue,caller,gaps)) {
        if (full(stats)) break;
        const target=targets.find(t=>!found.has(t) && matchesRemote(claim,t,frame.state,frame.context,input));
        if (!target && (loss(input) || input.event.kind.endsWith("::TimedOut"))) continue;
        const move=propose(p,batch,frame,input,gaps,stats);
        if (!move) continue;
        const more=[...path,move];
        if (target) {
          stats.stores++;
          found.set(target,await replayPeerWriter(fresh,paths,more,claim,target));
          if (found.size===targets.length) return targets.map(t=>found.get(t));
        }
        if (!move.resume && !loss(input) && move.frame.pending.length===1 && !move.frame.timers.length &&
          more.length<bounds.steps && todo.length+next.length<bounds.paths) next.push(more);
      }
      // Prefer a choice that passes the generated comparison on the
      // request. This only orders proposals before replaying later reads.
      const bit=path=>Number(Object.values(path.at(-1).frame.pending[0].payload??{}).includes(true));
      todo.push(...next.sort((a,b)=>bit(b)-bit(a)));
      if (full(stats)) break;
    }
  }
  if (full(stats)) gaps.add("budget");
  throw new Error("Committed examples for "+found.size+" of "+targets.length+" assigned reply cases");
}

// Prefer distinct strings for a caller's private credentials and public
// receipt. Repeating the ticket at both sites can mask a crossed field.
function distinguish(p,path,children) {
  const prefix=path.slice(0,-1), last=path.at(-1);
  if (typeof last.reply?.value!=="string") return path;
  for (const next of children(p,prefix)) {
    const {frame,reply}=next.at(-1), v=reply.value;
    if (frame.waiting && !frame.pending.length && reply.tag===last.reply.tag &&
        typeof v==="string" && !contains(prefix[0].input.init,v) &&
        !prefix.some(s=>s.reply?.value===v)) return next;
  }
  return path;
}

async function assignments(p,waiting,stats,gaps) {
  const batches=[];
  for (let n=1;n<=Math.min(2,waiting.length) && !full(stats);n++) {
    const paths=waiting.slice(0,n);
    const [one,two]=paths;
    if (two && same(one.at(-1).frame.waiting.subject,two.at(-1).frame.waiting.subject)) break;
    const owner=p.key?one[0].input.init[p.key]:"caller-1";
    stats.stores++;
    let assignment;
    try { assignment=await replay(p,one,undefined,two,owner); }
    catch (e) { if (!rejected(e)) peerFailure(e); gaps.add(e.message.slice(0,100)); continue; }
    const {queue,input}=assignment;
    const remaining=two && {operation:queue.operation,head:queue.tail.value,tail:option()};
    const w=queuedWriter(p.writer,queue,remaining);
    stats.decisions++;
    const initial=directReplyStep(w,undefined,input,gaps);
    if (initial?.frame.pending.length===1 && !initial.frame.timers.length && !initial.observation.emits.length)
      batches.push({w,paths,queue,initial});
  }
  requireThat(batches.length,"No live Writer request from a fresh caller queue");
  return batches;
}

export async function remotePeer(compiler,file,plan,p,peerFile,search) {
  const {role}=p.machine.local, writer=role==="writer", {explored}=search;
  const fresh=await enforcedProgram(compiler,file,p);
  let pair,bound,examples;
  if (writer) {
    const shared=new Set();
    const {p:task,waiting,children,stats}=await writerCallers(compiler,file,plan.digest,shared,performance.now()+5000,peerFile);
    pair=task.local;
    const callers=waiting.map(path=>distinguish(task,path,children));
    explored.decisions+=stats.decisions;
    const batches=await assignments(task,callers,explored,shared);
    bound={...await enforcedProgram(compiler,pair.task.file,task),writer:fresh,local:pair};
    examples=async(h,claim,gaps)=>{
      for (const issue of shared) gaps.add(issue);
      return writerExamples(task,bound,batches,claim,explored,gaps);
    };
  } else {
    bound=await beforeHandoff(compiler,file,fresh,peerFile);
    pair=bound.info.local;
    examples=(h,claim,gaps)=>remoteExamples(plan,p,bound,h,claim,search,gaps,replayPeerTask);
  }
  const {operation,reply,selection}=pair;
  const peer={role,operation,reply,selection,task:pair.task.compiled,writer:pair.writer.compiled,
    ...bound.key && {key:bound.key}};
  requireThat(peer[role]===plan.digest && same(p.machine.source,fresh.machine.source) &&
    same(p.machine.inputs,fresh.machine.inputs) && same(p.machine.local,fresh.machine.local) &&
    same(p.machine.terminalTags,fresh.machine.terminalTags),"Changed paired source or peer");
  return {peer,rule:(h,proposed)=>peerRule(plan,p,h,peer,proposed),
    async examples(h,claim,gaps) {
      requireThat(claim.state===h.from && claim.event===h.event && claim.line===h.line &&
        same(claim.peer,peer),"Different paired handler or peer selection");
      return examples(h,claim,gaps);
    }};
}
