// A worker can keep replacing the alarm meant to stop a retry loop.
// Certify a specific sequence of replies from the generated decisions.
// The saved data and commands must recur exactly. Only delivery IDs
// and times may change. Neither a sample nor equal state labels suffice.
import { decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { independent } from "./iteration.mjs";
import { fields,hash,requireThat,same } from "./load.mjs";

const digest=data=>hash(JSON.stringify(data));
const max=Number.MAX_SAFE_INTEGER;
const answer=({command,reply},id)=>({kind:command.kind+"::"+reply.tag,attemptId:id,claimGen:1,
  ...(reply.value===undefined?{}:{payload:reply.value})});

function edge(m,context,here,next,timer,at,token) {
  const event=answer(here,1);
  m.protocol.event(event);
  if (typeof token==="symbol") {
    const get=()=>{throw Error("Decision read a delivery ID");};
    for (const key of ["attemptId","claimGen"]) Object.defineProperty(event,key,{get,enumerable:true});
  }
  let issued=0;
  const out=m.step(here.state,event,()=>{issued++;return token;},at,context);
  requireThat(!out.deferred && !out.emits.length && !out.transfers?.length && !out.cancelledAttempts.length &&
    issued===1 && same(out.outboxCmds,[{...next.command,attemptId:token}]) && same(out.nextState,next.state) &&
    same(out.timers,timer?[timer]:[]) && (!timer || out.entered),"Decision did not restore the next request and alarm");
  if (typeof token!=="symbol") m.protocol.decision(m.version,out,context);
}

// No prefix is trusted here. Reopen the plan, check every handler for
// clock and allocation reads and revalidate every exchange. A certificate
// alone establishes closure. A separate guarded SQLite script reaches it.
export function checkTimerRearm(compiler,p,proof) {
  const {digest:expected,...data}=proof;
  const {context,timer,word}=data,{machine:m}=p,v=m.protocol;
  requireThat(data.schema==="timer-rearm" && data.program===p.info.digest && digest(data)===expected &&
    !m.local && Array.isArray(word) && word.length>=1 && word.length<=4,"Changed or unsupported timer repeat");
  const plan=inductionPlan(compiler,p.info.file,data.program);
  fields(timer,["name","delayMs"]);
  requireThat(Number.isSafeInteger(timer.delayMs) && timer.delayMs>1 &&
    plan.timers.some(t=>t.state===word[0].state.tag && t.event===timer.name && t.delayMs===timer.delayMs),
    "Different relative timer");
  v.context(context);
  let minimum=0,maximum=0;
  const edges=word.map((here,i)=>{
    fields(here,["state","command","reply"]);
    const {state,command,reply}=here,from=state.tag,event=answer(here,1).kind;
    const next=word[(i+1)%word.length],alarm=i+1===word.length?timer:null;
    const line=independent(plan,m,from,event);
    requireThat(!m.terminalTags.has(from) && m.inputs.replies.has(event) &&
      !["UncertainCrash","Expired"].includes(reply.tag) && !Object.hasOwn(command,"attemptId") &&
      command.safeUntilMs==null && Number.isSafeInteger(command.timeoutMs) && command.timeoutMs>0,
      "Expected one request without an absolute cutoff");
    v.state(m.version,state);
    v.command({...command,attemptId:1},context);
    v.reply(command.kind,reply);
    v.exchange(command.kind,command.payload,context,reply);
    const timeout=reply.tag==="TimedOut";
    const minMs=timeout?command.timeoutMs:0,maxMs=timeout?command.timeoutMs:command.timeoutMs-1;
    minimum+=minMs;
    maximum=Math.min(timer.delayMs-1,maximum+maxMs);
    for (const [at,id] of [[0,2],[max-timer.delayMs,max],[0,Symbol("fresh")]]) edge(m,context,here,next,alarm,at,id);
    return {from,event,line,to:next.state.tag,minMs,maxMs};
  });
  const minMs=Math.max(1,minimum);
  requireThat(minMs<=maximum && digest(data)===expected,"No positive turn fits before the alarm");
  return {edges,minMs,maxMs:maximum};
}

function image(f) {
  if (f.waiting || f.deferred.length || f.pending.length!==1) return;
  const [{attemptId,...command}]=f.pending;
  if (attemptId+1!==f.next || command.safeUntilMs!=null) return;
  return {state:f.state,command};
}

export function rearm(compiler,p,row,start,work) {
  const end=image(work.at(-1).frame);
  if (!end || !same(start.timers,[{name:row.event,due:start.now+row.delayMs}])) return;
  // An immediate answer may replace the timer ID without moving its
  // due date. Start at the latest matching live request at that time.
  const offset=1+work.findLastIndex(({frame:f})=>f.now===start.now && same(f.timers,start.timers) && same(image(f),end));
  if (offset) {
    start=work[offset-1].frame;
    work=work.slice(offset);
  }
  if (!work.length || work.length>4 || !same(image(start),end)) return;
  const {context}=start,word=[];
  let frame=start;
  for (const step of work) {
    const {input:{event,claimAtMs},steps,frame:after}=step;
    const current=image(frame);
    if (!current || !same(frame.context,context) || steps.length!==1 || steps[0].deferred ||
        event.attemptId!==frame.next-1 || event.claimGen!==1 || after.next!==frame.next+1 ||
        (claimAtMs!==undefined && claimAtMs!==frame.now)) return;
    const reply={tag:event.kind.split("::")[1],...(event.payload===undefined?{}:{value:event.payload})};
    if (!same(answer({...current,reply},event.attemptId),event)) return;
    word.push({...current,reply});
    frame=after;
  }
  if (!same(context,frame.context) || !same(image(start),image(frame))) return;
  const data={schema:"timer-rearm",program:p.info.digest,context,timer:{name:row.event,delayMs:row.delayMs},word};
  const proof=JSON.parse(JSON.stringify({...data,digest:digest(data)}));
  requireThat(same(word,proof.word) && same(context,proof.context),"Changed timer cycle data");
  const law=checkTimerRearm(compiler,p,proof);
  // Following the first observed delay, try the latest complete turn
  // with each ordinary reply strictly before its own timeout.
  let slack=law.maxMs-law.edges.reduce((n,e)=>n+e.minMs,0);
  const second=[];
  for (const [i,{minMs,maxMs}] of law.edges.entries()) {
    const extra=Math.min(slack,maxMs-minMs);
    slack-=extra;
    const input={atMs:frame.now+minMs+extra,event:answer(word[i],frame.next-1)};
    const step=decision(p,frame,input);
    frame=step.frame;
    requireThat(same(image(frame),image(work[i].frame)) && same(frame.context,context),"Second turn changed work");
    second.push({input,...step});
  }
  return {second,proof,prefixLength:row.sample.prefixLength+offset,...law};
}
