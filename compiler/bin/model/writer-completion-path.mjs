// Try concrete replies against the generated decisions. The live queue
// and SQLite are both absent here. A path is a proposal until replayed.
import {ContractError} from "../../../runtime/src/index.ts";
import {advance} from "./decision-model.mjs";
import {option,same} from "./load.mjs";
import {contains} from "./recover-local.mjs";
import {answers,Unsupported} from "./recovery.mjs";
import {fault} from "./source-inputs.mjs";
import {distinct} from "./sample-values.mjs";

export const limits=Object.freeze({rounds:10,positions:48,replies:8});
const prefix=(operation,[a,b])=>a && {operation,head:a.subject,tail:option(b?.subject)};

// On a decision with a nested reply the outgoing guard sees the next
// prefix. That prefix may be empty even though the incoming request had
// a subject. An enforce ... from rule can stop this decision early.
function decision(p,queue,step) {
  const {writer:w}=p, {machine:m}=w, {protocol}=m;
  return {...w,machine:{...m,protocol:{...protocol,decision(v,s,ctx){
    const last=queue.length===1 && s.transfers?.[0]?.kind==="reply";
    const pending=s.transfers?.[0]?.kind==="reply" ? queue.slice(1) : queue;
    try { protocol.decision(v,s,ctx,prefix(p.local.operation,pending)); }
    catch (e) {
      if (!(last && e instanceof ContractError)) throw e;
      const rule=w.layout.rules?.find(r=>r.from===p.local.operation && !r.reply &&
        s.outboxCmds.some(q=>q.kind===r.operation) && new ContractError(r).message===e.message);
      if (!rule) throw e;
      // A proposal only. No further step may use this rejected state.
      step.guard={name:rule.name,operation:rule.operation,error:e.message};
    }
  }}}};
}

function propose(p,node,queue,path,reply) {
  const {writer:w,local}=p,{frame,moves}=node,[cmd]=frame.pending;
  const event={kind:cmd.kind+"::"+reply.tag,attemptId:cmd.attemptId,claimGen:1,payload:reply.value};
  const line=w.machine.source.states[frame.state.tag]?.on[event.kind];
  if (!line) return;
  const item={cmd,reply,line,from:frame.state.tag};
  const {frame:next,observation:o}=advance(decision(p,queue,item),frame,{atMs:frame.now,event});
  if (!next || next.deferred.length || next.timers.length || o.emits.length || o.transfers.length>1) return;
  const [transfer]=o.transfers;
  if (transfer) {
    const [{subject,owner}]=queue, before=path.at(-1).frame;
    // Only try a verifier which accepts a verbatim reply for this
    // queue head, on a command that actually carries the subject.
    if (transfer.kind!=="reply" || transfer.operation!==local.operation ||
        !same(transfer.subject,subject) || !contains(cmd.payload,subject) ||
        !same(transfer.value,reply.value)) return;
    p.machine.protocol.exchange(local.operation,subject,before.context,
      {tag:local.reply.split("::")[1],value:transfer.value});
    const resume=advance(p,before,{atMs:frame.now,event:{kind:local.reply,payload:transfer.value}});
    if (!resume.frame || resume.frame.deferred.length || resume.frame.waiting ||
        resume.observation.transfers.length || resume.observation.emits.length) return;
    item.resume={owner,subject,value:transfer.value,frame:resume.frame};
  }
  item.done=o.done;
  item.left=queue.length-Number(!!transfer);
  item.frame=next;
  return {moves:[...moves,item],frame:next,score:node.score+(transfer?echoes(moves,reply):0)};
}

// When two equally short scripts reach the same place, prefer one
// whose confirmation echoes more fields of a preceding write. This
// orders proposals only. It makes no promise of remote consistency.
function echoes(moves,reply) {
  const prior=moves.at(-1);
  if (!prior || prior.cmd.readonly || !reply.value || typeof reply.value!=="object") return 0;
  const fields=Object.values(prior.cmd.payload);
  const values=Object.values(reply.value);
  return fields.filter(x=>x!==null && typeof x!=="object" && values.includes(x)).length;
}

function choices(p,node,queue,path,gaps) {
  const {frame}=node,[cmd]=frame.pending;
  const current=prefix(p.local.operation,queue);
  const caller={machine:p.machine,context:path.at(-1).frame.context};
  const extra=[];
  const ordinary=answers(p.writer,cmd,frame.context,gaps,current,caller,extra);
  return distinct([...ordinary,...extra]).filter(r=>r.tag!=="TimedOut");
}

export function completionPath(p,paths,assigned,initial,gaps,stats) {
  const todo=[], seen=new Map();
  let complete,blocked;
  const prefer=(a,b)=>a && (a.moves.length<b.moves.length || a.moves.length===b.moves.length && a.score>=b.score)?a:b;
  function schedule(node) {
    const {frame,moves}=node;
    const index=assigned.length-(moves.at(-1)?.left??assigned.length), [cmd]=frame.pending;
    if (frame.pending.length!==1 || frame.timers.length || cmd.safeUntilMs!=null && cmd.safeUntilMs<=frame.now) return;
    // Collapse repeated samples when scheduling. This limits search,
    // and gives no guarantee about a later visit or an unseen reply.
    const prior=moves.at(-1)?.cmd;
    const key=JSON.stringify([index,frame.state,cmd.kind,cmd.payload,cmd.timeoutMs,cmd.safeUntilMs,
      prior && !prior.readonly && prior.payload]);
    if (seen.has(key)) {
      const i=seen.get(key);
      todo[i]=prefer(todo[i],node);
    } else if (todo.length<limits.positions) {
      seen.set(key,todo.length);
      todo.push(node);
    }
  }
  schedule({frame:initial,moves:[],score:0});
  for (const node of todo) {
    const index=assigned.length-(node.moves.at(-1)?.left??assigned.length), queue=assigned.slice(index);
    stats.positions++;
    let options;
    try { options=choices(p,node,queue,paths[index],gaps); }
    catch (e) { if (!(e instanceof Unsupported || fault(e))) throw e; gaps.add(e.message); continue; }
    for (const reply of options.slice(0,limits.replies)) {
      stats.replies++;
      let next;
      try { next=propose(p,node,queue,paths[index],reply); }
      catch(e) { if (fault(e) || e instanceof ContractError) continue; throw e; }
      if (!next) continue;
      const last=next.moves.at(-1);
      if (last.guard || last.done!==(last.left===0)) blocked=prefer(blocked,next);
      else if (last.done) complete=prefer(complete,next);
      else if (next.moves.length<limits.rounds) schedule(next);
    }
  }
  return (blocked??complete)?.moves;
}
