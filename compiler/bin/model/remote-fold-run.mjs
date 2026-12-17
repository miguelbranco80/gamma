// Check the printed equations against every intermediate SQLite decision,
// even when a later absolute edit overwrites a wrong intermediate value.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {evaluate} from "./decision-rule.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash} from "./load.mjs";
import {compareCallers} from "./remote-fifo-run.mjs";
import {foldProof} from "./remote-fold-proof.mjs";
import {substitute,valid} from "./source-inputs.mjs";

const count=8;

// Try crossing zero and the first positive constant on both sides. The
// original valid caller remains available if a proposed input is refused.
// None of these values or sample sizes appear in the induction.
export function foldSuffix(p,e,t,fold) {
  const pair=t.inputs.slice(-3,-1);
  const limit=fold.fixed.map(f=>observed({saved:e.state.value},f)).find(v=>v>0)??1;
  return [0,-1,limit-1,2,limit+1,0].map((n,i)=>{
    const {event,atMs}=pair[i%2], next={...event,eventId:"early-"+(i+2)};
    const h=fold.source.rows.find(r=>r.event===event.kind);
    const key=Object.keys(h.shape).find(k=>/^input(\.|$)/.test(k));
    const payload=substitute(event.payload,{[key]:n},["input"]);
    const candidate={event:{...next,payload},atMs};
    return valid(p,candidate)?candidate:{event:next,atMs};
  });
}

function verify(fold,rule,previous,event,next,context,now) {
  const vars={saved:previous.value,input:event.payload,start:context,now};
  check(fold.fields.every((field,i)=>{
    const actual=observed({saved:next.value},field);
    return Number.isSafeInteger(actual) && actual===evaluate(rule.values[i],vars);
  }),"Different saved FIFO value after "+rule.event);
}

export function checkFold(row,digest) {
  const {claim,commit,examples,buffered}=row, {graph,fold,extended,proof}=commit;
  const {script,expected}=foldProof(digest,claim,graph,fold);
  check(commit.status==="proved" && proof.digest===hash(script) && same(expected,proof.expected) &&
    extended.length===buffered.length,"Different FIFO equations or incomplete repeated entry proof");
  const [c]=claim.cells, [base,...callers]=fold.rules;
  for (const e of examples) {
    const {event,atMs}=e.inputs.at(-1);
    verify(fold,base,e.prior,event,e.state,e.context,atMs);
  }
  for (const [i,t] of extended.entries()) {
    const pair=buffered[i];
    compareCallers(claim,examples[t.example],t,count);
    check(t.example===pair.example && same(t.batch.before.slice(0,2),pair.batch.before) &&
      t.batch.before.every((x,j)=>x.kind===pair.batch.before[j%2].kind),"Different repeated FIFO prefix");
  }
  for (const t of [...buffered,...extended]) {
    const {batch:{order,before,inbox,alarms}}=t, e=examples[t.example];
    const due=e.inputs.at(-1).atMs+c.arm.delayMs;
    check(!t.terminal && !inbox.length && order.length===before.length+1 &&
      same(order[0].next,e.state) && same(order.at(-1).next,t.state) &&
      order.every(d=>!d.ignored && !d.deferred && !d.queued.length && d.next.tag===c.to) &&
      t.outbox.every(q=>q.attemptId<e.schedule.nextAttemptId),"Different repeated FIFO work or consumption");
    for (const [i,d] of order.slice(1).entries()) {
      const rule=callers.find(r=>r.event===d.input.kind);
      check(rule && d.entered===rule.entered,"Different FIFO re-entry");
      verify(fold,rule,order[i].next,d.input,d.next,e.context,d.atMs);
    }
    const entries=order.filter(d=>d.entered).length;
    check(entries>0 && alarms.length>=entries &&
      alarms.slice(-entries).every((a,i)=>a.name===c.arm.event && a.due===due &&
        a.id===alarms.length-entries+i+1 && a.status===(i+1===entries?"Active":"Cancelled")) &&
      same(t.timers,[{name:c.arm.event,due}]),"Different final FIFO alarm generation");
  }
}
