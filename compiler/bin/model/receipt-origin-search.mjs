// Ask for a complete path, not merely a different receipt at the same
// saved state. The original example can agree by accident when the saved
// copy is a constant or only changes on a subsequent timeout.
import {and,or} from "./induction-logic.mjs";
import {limit,wire} from "./receipt-origin-model.mjs";
import {selected} from "./receipt-origin-proof.mjs";
import {matchesRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {get} from "./reply-contrasts-run.mjs";
import {rebootInputs,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,rename} from "./source-prefix.mjs";

const bounds={...prefixLimits,...limit.search};

function* candidate(p,steps,c,pair,rule,target,stats,gaps) {
  function* next(i,frame,prefix,write) {
    const step=steps[i], last=i===steps.length-1;
    if (step.from!==(frame?.state.tag??null) || step.event?.endsWith("::Expired")) return;
    for (const x of rebootInputs(p,step,frame,gaps)) {
      if (stats.decisions>=bounds.decisions) return;
      if (p.machine.inputs.events.has(step.event)) x.event.eventId="receipt-"+i;
      if (!valid(p,x) || x.event?.timerId) continue;
      if (x.event?.attemptId) {
        const [q]=frame.pending;
        if (frame.pending.length!==1 || q.attemptId!==x.event.attemptId ||
            frame.timers.some(t=>t.due<=frame.now) || q.safeUntilMs!=null && q.safeUntilMs<=frame.now ||
            !step.event.endsWith("::TimedOut") && x.atMs-frame.now>=q.timeoutMs) continue;
      }
      if (last) {
        if (!write || !matchesRemote(rule.claim,target,frame.state,frame.context,x)) continue;
        const vars={sent:write.payload,input:x.event.payload};
        if (get(vars,wire(pair.input))===get(vars,wire(pair.sent))) continue;
      }
      stats.decisions++;
      const result=directReplyStep(p,frame,x,gaps);
      if (!result || result.frame.state.tag!==step.to || result.observation.emits.length) continue;
      const writes=result.queued[0].filter(s=>s.kind===c.operation);
      if (writes.length>1 || writes.length && write) continue;
      const inputs=[...prefix,x];
      if (last) yield {inputs,target};
      else yield* next(i+1,result.frame,inputs,writes[0]??write);
    }
  }
  yield* next(0,undefined,[]);
}

export function* differentReceipts(plan,p,c,route,rule,target,pending,stats) {
  const h=plan.handlers.find(x=>x.from===route.state && x.event===route.event);
  const jobs=h.routes.filter(r=>r.to===c.selector.to).flatMap(r=>route.pairs
    .filter(x=>!x.equal && pending.has(x.input))
    .map(pair=>({h,r,target:pair})));
  function restrict(path) {
    const n=path.length-1, {h,r,target}=path[n];
    const different=[];
    for (const [i,step] of path.slice(0,n).entries()) {
      for (const s of step.r.sends) if (s.operation===c.operation) {
        different.push(and([rename(s.when,i),"(distinct "+rename(s.fields[target.sent],i)+
          " "+rename(h.vars[target.input],n)+")"]));
      }
    }
    return and([rename(selected(plan,c.selector,r),n),or(different)]);
  }
  const explored={assignments:0}, gaps=new Set();
  stats.decisions??=0;
  try {
    for (const {steps,target:pair} of proposals(plan,jobs,{explored},gaps,bounds,restrict)) {
      if (stats.decisions>=bounds.decisions || !pending.size) break;
      if (!pending.has(pair.input)) continue;
      yield* candidate(p,steps,c,pair,rule,target,stats,gaps);
    }
  } finally {
    (stats.searches??=[]).push({...explored,gaps:[...gaps]});
  }
}
