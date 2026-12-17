// Anchor each proposed route in the runner. Inspect the original write
// in the outbox even when the last reply answers a different operation.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat} from "./load.mjs";
import {limit,wire} from "./receipt-origin-model.mjs";
import {checkRemoteExample,matchesRemote,replayRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {get} from "./reply-contrasts-run.mjs";
import {differentReceipts} from "./receipt-origin-search.mjs";

function trace(p,inputs) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    const next=directReplyStep(p,path.at(-1)?.frame,input,new Set());
    requireThat(next,"Cannot reconstruct receipt decision");
    path.push(next);
  }
  return path;
}

export function inspectOrigin(c,route,t,{rule,index}) {
  const {example,rows}=t;
  checkRemoteExample(rule.claim,example);
  const {inputs,state,source,target}=example, {selector:s}=c;
  const event=inputs.at(-1).event;
  check(route.event===event.kind && route.state===example.prior.tag && target.i===index &&
    example.terminal && state.tag===s.to && (!s.field || same(get({saved:state.value},wire(s.field)),s.literal)) &&
    rows.length===example.schedule.nextAttemptId-1+(example.requests?.length??Number(!!example.request)) &&
    rows.every((r,i)=>r.attemptId===i+1) &&
    same(rows.find(x=>x.attemptId===event.attemptId),source),"Different receipt or durable request inventory");
  const writes=rows.filter(x=>x.kind===c.operation);
  if (!route.one) return [];
  check(writes.length===1 && !writes[0].readonly && writes[0].attemptId<example.schedule.nextAttemptId,
    "Receipt does not follow exactly one original write");
  const sent=writes[0], vars={input:event.payload,sent:sent.payload};
  check(source.readonly || sent.attemptId===event.attemptId,"Different original write answered");
  return route.pairs.flatMap(pair=>{
    const a=get(vars,wire(pair.input)), b=get(vars,wire(pair.sent));
    check(a!==undefined && b!==undefined,"Missing original request or receipt value");
    if (same(a,b)) return [];
    check(!pair.equal,"Receipt disagrees with a proved request field");
    return [{...pair,queued:b,received:a}];
  });
}

export async function originRuns(p,fresh,c,targets,contrasts,stats,plan) {
  const trials=[];
  for (const [i,t] of targets.entries()) {
    const {rule,index}=t, r=c.routes[i];
    const base=rule.examples.find(e=>e.target.i===index);
    requireThat(base,"No successful receipt example");
    const pending=new Set(r.pairs.filter(x=>!x.equal).map(x=>x.input));
    const samples=[base];
    for (const x of contrasts) {
      if (x.event!==r.event || x.state!==r.state) continue;
      for (const trial of [x.base,...x.changes.map(c=>c.run)]) {
        if (trial.example.target.i===index) samples.push(trial.example);
      }
    }
    function* proposals() {
      yield* samples;
      if (r.one && pending.size) yield* differentReceipts(plan,p,c,r,rule,base.target,pending,stats);
    }
    const runs=[];
    for (const s of proposals()) {
      if (s!==base && (!r.one || !pending.size)) break;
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
      for (const change of changes) if (pending.delete(change.input)) useful=true;
      if (useful) runs.push(sample);
    }
    trials.push(runs);
  }
  return trials;
}
