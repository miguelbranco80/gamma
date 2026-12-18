// Run a separate integer ledger over each generated prefix, including
// ignored and deferred inputs. No guard or symbolic field term is used.
const nat=value=>Number.isSafeInteger(value) && value>=0;

export function replyBalanceAudit(result,observed,sampled) {
  if (result?.status!=="proved") return;
  const checks=sampled.replyBalances=result.rows.map(r=>({steps:0,updates:r.changes.map(()=>0),both:0}));
  return ({from,event,handled,next},prior,counts)=>{
    for (const [i,law] of result.rows.entries()) {
      const key="reply-balance("+i+")";
      const miss={check:"induction",reason:"Execution refutes a reply balance",
        from,event:event?.kind??null,target:next.tag,opening:law.opening};
      if (from===null) counts.set(key,{opening:observed(prior,law.opening),plus:0n,minus:0n});
      const history=counts.get(key);
      if (!nat(history?.opening)) return miss;
      let {opening,plus,minus}=history;
      const matches=(fields,vars)=>{
        if (!Array.isArray(fields)) return false;
        const ns=fields.map(k=>k===law.opening?opening:observed(vars,k));
        const total=BigInt(opening)+plus-minus;
        return ns.every(nat) && (!law.capped || total<=BigInt(opening)) &&
          ns.reduce((n,v)=>n+BigInt(v),0n)===total;
      };
      const stopped=law.carrier[next.tag]===null;
      if (from!==null && !matches(law.carrier[from],prior) &&
          !(stopped && from===next.tag && !handled)) return miss;
      const index=handled?law.changes.findIndex(c=>c.from===from && c.event===event.kind && c.to===next.tag):-1;
      const row=checks[i];
      if (index!==-1) {
        const {field,sign}=law.changes[index],n=observed(prior,field);
        if (!nat(n) || stopped || ![1,-1].includes(sign)) return miss;
        if (sign>0) plus+=BigInt(n);
        else minus+=BigInt(n);
        row.updates[index]++;
      }
      if (!stopped && !matches(law.carrier[next.tag],{saved:next.value})) return miss;
      counts.set(key,{opening,plus,minus});
      row.steps++;
      if (plus && minus) row.both++;
    }
  };
}
