// Recompute actual totals over generated executions, including FIFO
// snapshots. Each search branch already has its own copy of counts.
import {hash} from "./load.mjs";

export function replyTotalAudit(result,observed,sampled) {
  if (result?.status!=="proved") return;
  const checks=sampled.replyTotals=result.rows.map(()=>({steps:0,counted:0,positive:0,repeated:0}));
  return ({from,event,handled,next},prior,counts)=>{
    for (const [i,law] of result.rows.entries()) {
      const key="reply-total("+i+")",history=counts.get(key)??0;
      if (from===null) counts.set(key+"-start",observed(prior,law.opening));
      const opened=counts.get(key+"-start");
      const take=handled && law.from===from && law.event===event.kind && law.to===next.tag;
      const n=take ? observed(prior,law.amount) : 0;
      const stopped=law.stop.includes(next.tag);
      const stored=stopped ? 0 : observed({saved:next.value},law.carrier[next.tag]);
      const miss={check:"induction",reason:"Execution refutes a reply total",
        from,event:event?.kind??null,target:next.tag,field:law.amount,mode:law.mode};
      if (![opened,history,n,stored].every(x=>Number.isSafeInteger(x)&&x>=0)) return miss;
      const total=take && law.mode==="last" ? BigInt(n) : BigInt(history)+BigInt(n);
      if (total>BigInt(opened) || (!stopped && BigInt(stored)+total!==BigInt(opened))) return miss;
      counts.set(key,Number(total));
      const row=checks[i];
      row.steps++;
      if (take) {
        row.counted++;
        if (n>0) row.positive++;
        if (history>0) {
          row.repeated++;
          const before=observed(prior,law.carrier[from]);
          if (!Number.isSafeInteger(before) || BigInt(before)+BigInt(history)!==BigInt(opened)) return miss;
          const reply=Number.isSafeInteger(prior.input) ? prior.input : undefined;
          const different=reply!==undefined && reply!==n;
          if (n>0 && (!row.example || different && row.example.reply===row.example.amount)) {
            row.example={opened,before,amount:n,stored,...reply!==undefined?{reply}:{}};
            row.evidence=hash(JSON.stringify([result.evidence,i,row.example]));
          }
        }
      }
    }
  };
}
