// The prefix, service request and all clocks are fixed across trials.
// A proved reply rule identifies the immediate exit. When the reply
// merely saves a candidate, also try one recorded alarm and require its
// real SQLite handoff before reporting a later request.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {requireThat} from "./load.mjs";
import {checkRemoteExample,matchesRemote,replayRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {valid} from "./source-inputs.mjs";

export const limits={handlers:24,seeds:8,steps:12,fields:16,decisions:6000,stores:96};
export const get=(x,path)=>path.split(".").reduce((v,k)=>v && Object.hasOwn(v,k)?v[k]:undefined,x);
const direct=x=>x.example??x;
export const input=x=>direct(x).inputs.at(-1).event.payload;
export const vars=x=>({input:input(x),request:direct(x).source.payload,
  saved:direct(x).prior.value,start:direct(x).context});

export function withValue(root,path,value) {
  const result=structuredClone(root), keys=path.split("."), k=keys.pop();
  const holder=keys.reduce((v,s)=>v[s],result);
  requireThat(holder && Object.hasOwn(holder,k),"Unknown field in a reply trial");
  holder[k]=structuredClone(value);
  return result;
}

export function edited(inputs,field,value) {
  const last=inputs.at(-1);
  const event=withValue(last.event,"payload"+field.slice(5),value);
  return inputs.with(-1,{...last,event});
}

export function trace(p,inputs,stats,gaps) {
  if (inputs.length>limits.steps || !inputs[0]?.init || inputs[0].atMs!==0) return;
  const path=[];
  for (const i of inputs) {
    const previous=path.at(-1);
    if (previous?.observation.done || i.claimAtMs!==undefined || i.atMs<(previous?.frame.now??0) ||
        !Number.isSafeInteger(i.atMs) || /::(UncertainCrash|Expired)$/.test(i.event?.kind) || !valid(p,i)) return;
    requireThat(stats.decisions<limits.decisions,"Reply variation decision budget");
    stats.decisions++;
    const step=directReplyStep(p,previous?.frame,i,gaps);
    if (!step || step.observation.emits.length || step.frame.deferred.length) return;
    path.push(step);
  }
  return path;
}

export function pathFor(p,rule,{inputs,alarm},stats,gaps) {
  const path=trace(p,alarm?[...inputs,alarm]:inputs,stats,gaps);
  if (!path) return;
  const last=inputs.at(-1), before=path[inputs.length-2].frame;
  const {state:prior,context}=before;
  const source=before.pending.find(c=>c.attemptId===last.event.attemptId);
  if (!source || source.kind!==rule.event.split("::")[0] || last.event.claimGen!==1) return;
  const targets=rule.claim.cells.map((_,i)=>({i})).filter(t=>matchesRemote(rule.claim,t,prior,context,last));
  if (targets.length!==1) return;
  const [target]=targets, end=path.at(-1);
  const route={target:target.i,state:end.frame.state.tag,queued:end.queued[0].map(q=>q.kind)};
  if (alarm) {
    const timers=path.at(-2).frame.timers, t=timers[0], [q]=end.queued[0];
    if (path.at(-2).queued[0].length || timers.length!==1 || alarm.event.timerId!==1 || alarm.event.kind!==t.name ||
        t.due!==alarm.atMs || t.due!==alarm.event.payload.at || !end.entries[0] ||
        end.frame.pending.length!==end.queued[0].length || end.queued[0].length>1 ||
        q && (q.readonly || q.safeUntilMs!=null && alarm.atMs>=q.safeUntilMs)) return;
  }
  return {inputs,prior,context,source,path,target,route,alarm};
}

export async function replay(p,rule,proposal,stats) {
  const {path,target,alarm}=proposal;
  requireThat(stats.stores+1+Number(!!alarm)<=limits.stores,"Reply variation store budget");
  stats.stores++;
  const prefix=alarm?path.slice(0,-1):path;
  const example=await replayRemote(p,prefix,rule.claim,target);
  if (!alarm) return {example};
  stats.stores++;
  const {batch,requests,calls,commits}=await eventTransaction(p,path,0,{validation:true});
  const {state,views,input}=commits.at(-1);
  const issued=batch.order[0].queued;
  const queued=requests.filter(q=>issued.includes(q.attemptId));
  const sent=calls.filter(c=>issued.includes(c.attemptId));
  check(same(input,alarm) && same(commits.slice(0,-1).map(c=>c.input),example.inputs) &&
    same(commits.at(-2).state,example.state) && same(commits.at(-2).views,example.views) &&
    same(requests.find(q=>q.attemptId===example.source.attemptId),example.source) &&
    batch.order.length===1 && same(issued,queued.map(q=>q.attemptId)),
    "Changed reply prefix at the recorded alarm");
  const fired=batch.alarms.find(a=>a.id===input.event.timerId);
  return {example,after:{input,state,views,queued,sent,fired}};
}

const work=x=>x.after?.queued??x.example.requests??(x.example.request?[x.example.request]:[]);
const state=x=>x.after?.state??x.example.state;
export function outcome(x) {
  return {target:x.example.target.i,state:state(x).tag,queued:work(x).map(q=>q.kind)};
}

export function checkRun(rule,x) {
  checkRemoteExample(rule.claim,x.example);
  const {after,example}=x;
  if (!after) return;
  const {input,queued,sent,fired}=after;
  const [t]=example.timers;
  check(!example.request && !example.requests?.length &&
    example.timers.length===1 && input.event.timerId===1 && input.event.kind===t.name &&
    same(fired,{id:1,owner:"sample",name:t.name,due:t.due,status:"Fired"}) &&
    t.due===input.atMs && input.event.payload.at===t.due && queued.length<=1 && queued.length===sent.length &&
    queued.every(({status,...q},i)=>{
      const {instanceId,atMs,boot,...call}=sent[i];
      return status==="Dispatched" && !q.readonly && q.claimGen===1 &&
        q.attemptId===example.schedule.nextAttemptId && (q.safeUntilMs==null || input.atMs<q.safeUntilMs) &&
        instanceId==="sample" && boot===1 && atMs===input.atMs && same(q,call);
    }),"Different alarm, queued write or adapter call");
}

export function checkPair(rule,base,{field,run}) {
  checkRun(rule,run);
  const a=base.example,b=run.example;
  const before=get(vars(base),field), after=get(vars(run),field);
  check(/^input(\.|$)/.test(field) && typeof before===typeof after && before!==after &&
    (["boolean","string"].includes(typeof before) || Number.isSafeInteger(before) && Number.isSafeInteger(after)) &&
    same(edited(a.inputs,field,after),b.inputs) && same(a.source,b.source) && same(a.schedule,b.schedule) &&
    same(a.prior,b.prior) && same(a.context,b.context) && same(base.after?.input,run.after?.input),
    "Expected one changed reply field with the same request, history and clocks");
  return same(outcome(base),outcome(run));
}
