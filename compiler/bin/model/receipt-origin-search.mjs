// Ask for a complete path, not merely a different receipt at the same
// saved state. The original example can agree by accident when the saved
// copy is a constant or only changes on a subsequent timeout.
import {and,or} from "./induction-logic.mjs";
import {limit,pairKey,wire} from "./receipt-origin-model.mjs";
import {selected} from "./receipt-origin-proof.mjs";
import {matchesRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {get} from "./reply-contrasts-run.mjs";
import {beforeCutoff} from "./reply-table-run.mjs";
import {rebootInputs,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,rename} from "./source-prefix.mjs";

const bounds={...prefixLimits,...limit.search};

// A replay pump hands off the whole pending batch. Do not reset a
// sibling's timeout when proposing the next answer in the same batch.
function handoff(frame,sent) {
  if (frame.timers.some(t=>t.due<=frame.now)) return false;
  for (const q of frame.pending) if (!sent.has(q.attemptId)) {
    if (q.safeUntilMs!=null && q.safeUntilMs<=frame.now) return false;
    sent.set(q.attemptId,frame.now);
  }
  return true;
}

function* candidate(p,steps,c,pair,rule,target,stats,gaps) {
  function* next(i,frame,prefix,writes,claims,armed) {
    const step=steps[i], last=i===steps.length-1;
    if (step.from!==(frame?.state.tag??null) || step.event?.endsWith("::Expired")) return;
    for (const x of rebootInputs(p,step,frame,gaps)) {
      if (stats.decisions>=bounds.decisions) return;
      if (p.machine.inputs.events.has(step.event)) x.event.eventId="receipt-"+i;
      if (!valid(p,x) || x.atMs>bounds.elapsedMs) continue;
      const alarm=x.event?.timerId;
      if (alarm && frame.timers.length!==1) continue;
      const sent=new Map(claims);
      if (x.event?.attemptId) {
        const q=frame.pending.find(q=>q.attemptId===x.event.attemptId);
        if (!q || !sent.has(q.attemptId) && !handoff(frame,sent)) continue;
        const elapsed=x.atMs-sent.get(q.attemptId);
        if (step.event.endsWith("::TimedOut") ? elapsed!==q.timeoutMs : elapsed>=q.timeoutMs) continue;
      }
      if (last) {
        if (!matchesRemote(rule.claim,target,frame.state,frame.context,x)) continue;
        if (!pair && writes.length<2) continue;
        if (pair && !writes.some(q=>get({input:x.event.payload},wire(pair.input))!==
          get({sent:q.payload},wire(pair.sent)))) continue;
      }
      stats.decisions++;
      const result=directReplyStep(p,frame,x,gaps);
      if (!result || result.frame.state.tag!==step.to || result.observation.emits.length) continue;
      // The model uses an active position. A committed sample names the
      // durable alarm generation, including firings after a retry.
      const inputs=[...prefix,alarm?{...x,event:{...x.event,timerId:armed}}:x];
      if (last) yield {inputs,target};
      else {
        if ((alarm || step.event?.endsWith("::UncertainCrash")) && !handoff(result.frame,sent)) continue;
        const added=result.entries[0]?result.frame.timers.length:0;
        yield* next(i+1,result.frame,inputs,writes.concat(result.queued[0].filter(s=>s.kind===c.operation)),
          sent,armed+added);
      }
    }
  }
  yield* next(0,undefined,[],[],new Map(),0);
}

// Save the bounded prefix budget for paths which could contain two
// queues before the receipt. The concrete count still checks each guard.
function repeats(plan,operation) {
  const count=r=>r.sends.filter(s=>s.operation===operation).length;
  const edges=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const after=new Set(edges.filter(s=>count(s.r)).map(s=>s.r.to));
  for (const tag of after) for (const {h,r} of edges) if (h.from===tag) after.add(r.to);
  return (path,choices)=>{
    const suffix=path.slice(0,-1).reduce((n,s)=>n+count(s.r),0);
    return choices.filter(({h,r})=>after.has(h.from) || suffix+count(r)>=2);
  };
}

export function* differentReceipts(plan,p,c,route,rule,target,pending,stats) {
  const h=plan.handlers.find(x=>x.from===route.state && x.event===route.event);
  const retry=repeats(plan,c.operation);
  const jobs=h.routes.filter(r=>r.to===c.selector.to).flatMap(r=>
    [...pending.values()].map(pair=>({h,r,target:pair,predecessors:pair?undefined:retry})));
  function restrict(path) {
    const n=path.length-1, {h,r,target}=path[n];
    const writes=[], times=[];
    for (const [i,step] of path.slice(0,n).entries()) {
      for (const s of step.r.sends) if (s.operation===c.operation) {
        const active=rename(s.when,i);
        writes.push(target ? and([active,"(distinct "+rename(s.fields[target.sent],i)+
          " "+rename(h.vars[target.input],n)+")"]) : "(ite "+active+" 1 0)");
        // A timeout on the just-issued write consumes its whole delay.
        // Leave enough time to hand off a subsequent retry before cutoff.
        const next=path[i+1].h;
        if (!target && next.event===c.operation+"::TimedOut")
          times.push("(=> "+active+" (= "+rename(next.vars.now,i+1)+" "+
            rename("(+ "+step.h.vars.now+" "+s.timeout+")",i)+"))");
      }
    }
    const test=target ? or(writes) : writes.length<2 ? "false" : "(>= (+ "+writes.join(" ")+") 2)";
    return and([rename(selected(plan,c.selector,r),n),test,...times,target?"true":beforeCutoff(path)]);
  }
  const explored={assignments:0}, gaps=new Set();
  stats.decisions??=0;
  try {
    for (const {steps,target:pair} of proposals(plan,jobs,{explored},gaps,bounds,restrict)) {
      if (stats.decisions>=bounds.decisions || !pending.size) break;
      if (!pending.has(pairKey(pair))) continue;
      yield* candidate(p,steps,c,pair,rule,target,stats,gaps);
    }
  } finally {
    (stats.searches??=[]).push({...explored,gaps:[...gaps]});
  }
}
