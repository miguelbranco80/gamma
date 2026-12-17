// A committed Writer decision must end the batch precisely when it
// answers the last caller. A stored start equation says nothing about
// this later transaction. Check the actual decision and nested response.
import {decideEarly} from "./early-input-run.mjs";
import {writerCallers} from "./guard-writer.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkedStart} from "./start-replay.mjs";
import {completionPath,limits} from "./writer-completion-path.mjs";
import {replayCompletion} from "./writer-completion-run.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";

const stamp=({evidence,...r})=>hash(JSON.stringify(r));

export async function writerCompletion(compiler,file,digest,e,peer) {
  if (!e.startRules?.claim?.assignment) return;
  const r={digest,status:"open",limits,cases:[],explored:{positions:0,replies:0},
    scope:"One assigned caller and two in both orders. One pending request per step, ordinary replies at the start clock.",
    assumptions:"Scripted external replies. The local test verifier accepts an exact echo on a request containing the assigned subject. No assurance of delivery, progress or real evidence."};
  const gaps=new Set();
  try {
    const start=checkedStart(e.startRules,digest);
    requireThat(start,"Changed Writer start evidence");
    const {assignment}=start.claim;
    r.start=start.proof.evidence;
    r.caller=assignment.caller;
    r.operation=assignment.operation;
    const {p,waiting:[a,b]}=await writerCallers(compiler,file,digest,gaps,performance.now()+5000,peer);
    requireThat(a && b && p.local.task.compiled===r.caller && p.local.operation===r.operation,
      "Writer completion needs the same caller and assignment");
    for (const [i,paths] of [[a],[a,b],[b,a]].entries()) {
      const ex=start.examples[i], {assigned}=ex.assignment, {head,tail}=ex.input.init;
      requireThat(assigned.length===paths.length && paths.every((path,j)=>
        same(path.at(-1).frame.waiting.subject,assigned[j].subject)),"Different caller inputs");
      const initial=decideEarly(queuedWriter(p.writer,{operation:r.operation,head,tail}),undefined,ex.input);
      requireThat(initial && same(initial.frame.state,ex.state),"Different initial Writer state");
      const moves=completionPath(p,paths,assigned,initial.frame,gaps,r.explored);
      if (!moves) { gaps.add("No completion script for assignment "+(i+1)); continue; }
      const sample=await replayCompletion(p,paths,ex,initial,moves);
      r.cases.push({index:i,...sample});
    }
    if (r.cases.some(x=>x.result==="blocked")) r.status="blocked";
    else if (r.cases.length===3) r.status="sampled";
  } catch (error) {
    if (error instanceof RequestMismatch) r.status="disagreement";
    r.error=error.message.slice(0,180);
  }
  if (gaps.size) r.gaps=[...gaps];
  r.evidence=stamp(r);
  return r;
}

export function checkedWriterCompletion(r,digest,start) {
  if (!digest || r?.digest!==digest || !r.start || !r.caller || !r.operation || !r.cases?.length ||
      r.evidence!==stamp(r) || !["sampled","blocked"].includes(r.status)) return;
  if (start!==undefined && checkedStart(start,digest)?.proof.evidence!==r.start) return;
  const blocked=r.cases.some(x=>x.result==="blocked");
  if ((r.status==="blocked")!==blocked || !blocked && r.cases.length!==3) return;
  return r;
}

export function writerCompletionLines(r,digest,start) {
  if (!digest || r?.digest!==digest) return [];
  if (r.status==="open" && r.evidence===stamp(r))
    return ["Writer completion remains open. "+(r.error??"Missing a replay.")];
  if (!checkedWriterCompletion(r,digest,start)) return [];
  const failures=r.cases.filter(x=>x.result==="blocked");
  const lines=["Writer completion · "+r.operation+". Test replies must echo evidence for the queued item."];
  if (!failures.length)
    return [...lines,"  SQLite finished with one caller and with two in both orders. These are examples."];
  const seen=new Set();
  for (const x of failures) {
    const m=x.steps.at(-1);
    const reason=m.guard ? "guard "+m.guard+" needs another caller for this request" :
      m.terminal ? "tried to finish with "+m.proposedRemaining+
        (m.proposedRemaining===1?" caller unanswered":" callers unanswered") :
      "tried to continue after the last answer";
    const where=m.from+" · "+m.request.kind+"::"+m.reply.tag+" L"+m.line;
    const count=m.remaining+" of "+x.callers.length+" still waiting";
    const key=JSON.stringify([where,count,reason]);
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push("  "+where+" · "+reason+".",
      "  SQLite rolled back the reply. "+count+". The request stays dispatched.");
    if (m.request.readonly===false || x.steps.some(s=>!s.request.readonly))
      lines.push("  Rolling back the reply cannot undo an external write.");
  }
  return lines;
}
