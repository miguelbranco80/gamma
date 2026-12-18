// Proposals only. Edit caller data or replies to the Writer's remote
// calls, then recompute every decision through the generated guards.
// A local answer is never offered directly to a SQLite caller.
import {ContractError} from "../../../runtime/src/index.ts";
import {advance} from "./decision-model.mjs";
import {same} from "./load.mjs";
import {contains,Unsupported} from "./recover-local.mjs";
import {fault} from "./source-inputs.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";
import {otherTicket} from "./reply-tickets.mjs";

export const limits={trials:128,leaves:24,stores:12};
const primitive=x=>typeof x==="string" || typeof x==="boolean" || Number.isSafeInteger(x);
const values=x=>Object.values(x??{}).filter(primitive);
const alternate=x=>typeof x==="boolean"?!x:typeof x==="number"?x-1:x==="other / β"?"alternate":"other / β";

export function edits(a,b,path=[]) {
  if (same(a,b)) return [];
  if (a && b && typeof a==="object" && typeof b==="object" && same(Object.keys(a).sort(),Object.keys(b).sort()))
    return Object.keys(a).flatMap(k=>edits(a[k],b[k],[...path,k]));
  return [{path,before:a,after:b}];
}

function leaves(value,path=[],rows=[]) {
  if (rows.length>=limits.leaves) return rows;
  if (primitive(value)) rows.push({path,value});
  else for (const [k,x] of Object.entries(value??{})) leaves(x,[...path,k],rows);
  return rows;
}

function replace(data,path,x) {
  if (!path.length) return x;
  const [k,...rest]=path, result=Array.isArray(data)?[...data]:{...data};
  result[k]=replace(data[k],rest,x);
  return result;
}

function replaceEqual(data,before,after) {
  for (const {value,path} of leaves(data)) if (value===before) data=replace(data,path,after);
  return data;
}

function step(program,frame,row,queue) {
  let input=row.input;
  if (frame) {
    const {reply}=row,[cmd]=frame.pending;
    if (frame.pending.length!==1 || !reply) throw new Unsupported("Expected one remote request");
    program.machine.protocol.reply(cmd.kind,reply);
    program.machine.protocol.exchange(cmd.kind,cmd.payload,frame.context,reply,queue);
    input={atMs:0,event:{kind:cmd.kind+"::"+reply.tag,attemptId:cmd.attemptId,claimGen:1,
      ...(reply.value!==undefined && {payload:reply.value})}};
  }
  const next=advance(program,frame,input);
  if (!next.frame || next.frame.deferred.length || next.frame.timers.length || next.observation.emits.length)
    throw new Unsupported("Expected a direct, untimed paired decision");
  row.input=input;
  row.frame=next.frame;
  return next;
}

export function rebuild(p,plan) {
  for (const caller of plan.callers) {
    let frame;
    for (const row of caller.path) frame=step(p,frame,row).frame;
    if (!frame.waiting || frame.pending.length || p.key && frame.context[p.key]!==caller.id) return;
    caller.wait=frame.waiting;
  }
  const [first,second]=plan.callers, head=first.wait.subject, other=second.wait.subject;
  if (same(head,other)) return;
  const tail={tag:"Some",value:other}, operation=p.local.operation;
  const queues=[{operation,head,tail},{operation,head:other,tail:{tag:"None"}}];
  plan.steps[0].input={atMs:0,init:{batch:plan.batch,head,tail}};
  let index=0,frame;
  for (const row of plan.steps) {
    if (index>=2) return;
    const program=queuedWriter(p.writer,queues[index],queues[index+1]);
    const next=step(program,frame,row,queues[index]);
    const {transfers}=next.observation;
    if (transfers.length!==Number(row.slot!==undefined)) return;
    if (transfers.length) {
      const [answer]=transfers, caller=plan.callers[index], before=caller.path.at(-1).frame;
      if (row.slot!==index || answer.kind!=="reply" || !same(caller.wait.subject,answer.subject) ||
          !same(answer.value,row.reply.value) || !contains(frame.pending[0].payload,answer.subject)) return;
      const {reply}=p.local;
      p.machine.protocol.exchange(operation,answer.subject,before.context,{tag:reply.split("::")[1],value:answer.value});
      // This prediction is compared with a separately recompiled pair.
      const result=advance(p,before,{atMs:0,event:{kind:reply,payload:answer.value}});
      if (!result.frame || !result.observation.done || result.frame.pending.length ||
        result.observation.transfers.length || result.observation.emits.length) return;
      caller.answer=answer.value;
      caller.frame=result.frame;
      index++;
    }
    frame=next.frame;
  }
  if (index===2 && p.writer.machine.terminalTags.has(frame.state.tag) && !frame.pending.length) return plan;
}

// If a read supplied a scalar to the following write, prefer an echoed
// scalar from the final receipt yielding the same decision bit. This is
// just a sample preference, never a claim about a recipient's history.
function align(plan,tryPlan) {
  let start=1;
  for (const [i,row] of plan.steps.entries()) {
    if (row.slot===undefined) continue;
    const fields=values(row.reply.value), bits=fields.filter(x=>typeof x==="boolean");
    if (bits.length===1) for (let j=start;j<i;j++) {
      const step=plan.steps[j],[write]=step.frame.pending;
      if (!write || write.readonly || !plan.steps[j-1].frame.pending[0]?.readonly ||
        !primitive(step.reply.value) || !values(write.payload).includes(step.reply.value)) continue;
      for (const v of fields.filter(x=>typeof x===typeof step.reply.value)) {
        const copy=structuredClone(plan);
        copy.steps[j].reply.value=v;
        const next=tryPlan(copy);
        if (next && values(next.steps[j].frame.pending[0].payload).includes(bits[0])) {plan=next;break;}
      }
    }
    start=i+1;
  }
  return plan;
}

export function* options(answer) {
  const fields=leaves(answer);
  for (const {path,value} of fields) yield ["reply",replace(answer,path,alternate(value))];
  for (const x of new Set(fields.map(f=>f.value))) {
    if (fields.filter(f=>f.value===x).length>1) yield ["coupled",replaceEqual(answer,x,alternate(x))];
  }
  for (const flag of fields.filter(f=>typeof f.value==="boolean")) {
    const changed=replace(answer,flag.path,!flag.value);
    for (const {path,value} of fields) if (typeof value==="string")
      for (const v of new Set(fields.map(f=>f.value))) if (typeof v==="string" && v!==value)
        yield ["choice",replace(changed,path,v)];
  }
}

function* subjects(p,base,slot) {
  const {path,wait}=base.callers[slot];
  for (let i=path.length-1;i>=0;i--) {
    const data=i?path[i].reply.value:path[i].input.init;
    for (const f of leaves(data)) {
      if (typeof f.value!=="string" || !contains(wait.subject,f.value) || !i && f.path[0]===p.key) continue;
      const plan=structuredClone(base), caller=plan.callers[slot];
      const value=alternate(f.value), altered=replace(data,f.path,value);
      if (i) caller.path[i].reply.value=altered;
      else caller.path[i].input.init=altered;
      const reply=plan.steps.find(s=>s.slot===slot).reply;
      reply.value=replaceEqual(reply.value,f.value,value);
      yield plan;
    }
  }
}

export function localPlans(p,seed,explored,gaps) {
  function tryPlan(candidate) {
    if (explored.trials>=limits.trials) {gaps.add("control budget");return;}
    explored.trials++;
    try {return rebuild(p,candidate);}
    catch(e) {if (!fault(e) && !(e instanceof ContractError || e instanceof Unsupported)) throw e;}
  }
  const base=align(seed,tryPlan), plans=[];
  for (const [slot,caller] of base.callers.entries()) {
    const visible=c=>Object.values(p.views).map(read=>read(c.frame.state));
    const original=visible(caller);
    const picked=new Set();
    for (const [kind,value] of options(caller.answer)) {
      if (explored.trials>=limits.trials) break;
      if (picked.has(kind)) continue;
      const proposal=structuredClone(base);
      proposal.steps.find(s=>s.slot===slot).reply.value=value;
      const next=tryPlan(proposal);
      if (!next || same(visible(next.callers[slot]),original)) continue;
      // The single-field control must preserve every earlier remote
      // answer. Aligning the new receipt can also rewrite a prior read.
      const plan=kind==="reply"?next:align(next,tryPlan);
      if (same(visible(plan.callers[slot]),original)) continue;
      picked.add(kind);
      plans.push({kind,slot,plan});
    }
    for (const proposal of subjects(p,base,slot)) {
      const plan=tryPlan(proposal);
      if (plan && edits(caller.wait.subject,plan.callers[slot].wait.subject).length===1) {
        plans.push({kind:"subject",slot,plan});
        break;
      }
    }
  }
  // Spend any remaining budget on a change the original search
  // deliberately skipped. The caller's result may retain a different
  // receipt without exposing that change in any public view.
  for (const [slot,caller] of base.callers.entries()) {
    for (const [kind,value] of options(caller.answer)) {
      if (kind!=="reply" || explored.trials>=limits.trials) break;
      const proposal=structuredClone(base);
      proposal.steps.find(s=>s.slot===slot).reply.value=value;
      const next=tryPlan(proposal), changed=next?.callers[slot];
      if (!changed || same(changed.frame.state,caller.frame.state)) continue;
      if (!Object.values(p.views).every(read=>same(read(caller.frame.state),read(changed.frame.state)))) continue;
      plans.push({kind:"hidden",slot,plan:next});
      break;
    }
  }
  if (plans.length+1<limits.stores && explored.trials<limits.trials) {
    const swap=otherTicket(p,base,tryPlan);
    if (swap) plans.push(swap);
  }
  return {base,plans};
}
