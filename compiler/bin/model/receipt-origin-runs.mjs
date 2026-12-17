// Anchor each proposed route in the runner. Inspect every prior write
// in the outbox even when the last reply answers a different operation.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat} from "./load.mjs";
import {limit,pairKey,wire} from "./receipt-origin-model.mjs";
import {checkRemoteExample,matchesRemote,replayRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {get} from "./reply-contrasts-run.mjs";
import {differentReceipts} from "./receipt-origin-search.mjs";

function trace(p,inputs) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    const frame=path.at(-1)?.frame;
    if (input.event?.timerId) {
      const [timer]=frame.timers;
      requireThat(frame.timers.length===1 && timer.name===input.event.kind &&
        timer.due===input.event.payload.at,"No matching receipt alarm");
      input.event.timerId=1; // only active position, verified against the durable ID on replay
    }
    const next=directReplyStep(p,frame,input,new Set());
    requireThat(next,"Cannot reconstruct receipt decision");
    path.push(next);
  }
  return path;
}

export const earlier=(c,{example,rows})=>rows.filter(x=>
  x.kind===c.operation && x.attemptId<example.schedule.nextAttemptId);

export function inspectOrigin(c,route,t,{rule,index}) {
  const {example,rows}=t;
  checkRemoteExample(rule.claim,example);
  const {inputs,state,source,target}=example, {selector:s}=c;
  const event=inputs.at(-1).event;
  const issued=example.requests??(example.request?[example.request]:[]);
  const before=example.schedule.nextAttemptId-1;
  check(route.event===event.kind && route.state===example.prior.tag && target.i===index &&
    example.terminal && state.tag===s.to && (!s.field || same(get({saved:state.value},wire(s.field)),s.literal)) &&
    rows.length===before+issued.length && same(rows.slice(before),issued) &&
    rows.every((r,i)=>r.attemptId===i+1) &&
    same(rows.find(x=>x.attemptId===event.attemptId),source),"Different receipt or durable request inventory");
  const writes=earlier(c,t);
  if (route.one) check(route.prior && writes.length===1 && !issued.some(q=>q.kind===c.operation),
    "Receipt does not follow exactly one original write");
  if (!route.prior) return [];
  check(writes.length && writes.every(q=>!q.readonly) &&
    (source.readonly || writes.some(q=>q.attemptId===event.attemptId)),"Missing prior write for receipt");
  const changes=[];
  for (const {attemptId,payload} of writes) for (const pair of route.pairs) {
    const vars={input:event.payload,sent:payload};
    const received=get(vars,wire(pair.input)), queued=get(vars,wire(pair.sent));
    check(received!==undefined && queued!==undefined,"Missing original request or receipt value");
    if (same(received,queued)) continue;
    check(!pair.equal,"Receipt disagrees with a proved request field");
    changes.push({...pair,attemptId,queued,received});
  }
  return changes;
}

export async function originRuns(p,fresh,c,targets,contrasts,stats,plan) {
  const trials=[];
  for (const [i,t] of targets.entries()) {
    const {rule,index}=t, r=c.routes[i];
    const base=rule.examples.find(e=>e.target.i===index);
    requireThat(base,"No successful receipt example");
    const pending=new Map(r.pairs.filter(x=>r.prior && !x.equal).map(x=>[pairKey(x),x]));
    // A separate concrete goal exercises a second queue even if every
    // comparison was proved. A missing example says nothing about count.
    if (r.prior && !r.one) pending.set("repeat",null);
    function* proposals() {
      yield base;
      for (const x of contrasts) {
        if (x.event!==r.event || x.state!==r.state) continue;
        for (const trial of [x.base,...x.changes.map(c=>c.run)]) {
          if (![...pending.values()].some(Boolean)) break;
          if (trial.example.target.i===index) yield trial.example;
        }
      }
      if (pending.size) yield* differentReceipts(plan,p,c,r,rule,base.target,pending,stats);
    }
    const runs=[];
    for (const s of proposals()) {
      requireThat(stats.stores<limit.stores,"Receipt replay limit");
      const path=trace(p,s.inputs);
      const last=path.at(-1), prior=path.at(-2).frame;
      requireThat(matchesRemote(rule.claim,s.target,prior.state,prior.context,last.input),"Different receipt exit");
      let rows;
      stats.stores++;
      const example=await replayRemote(fresh,path,rule.claim,s.target,x=>{rows=x;});
      check(same(example.inputs,s.inputs) && (!s.source || same(example.state,s.state) && same(example.source,s.source)),
        "Different receipt example after rebuilding");
      const sample={example,rows};
      const changes=inspectOrigin(c,r,sample,t);
      let useful=s===base;
      if (earlier(c,sample).length>1 && pending.delete("repeat")) useful=true;
      for (const change of changes) if (pending.delete(pairKey(change))) useful=true;
      if (useful) runs.push(sample);
      if (!pending.size) break;
    }
    trials.push(runs);
  }
  return trials;
}
