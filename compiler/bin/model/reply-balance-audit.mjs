// Run a separate integer ledger over each generated prefix, including
// ignored and deferred inputs. No guard or symbolic field term is used.
import {hash} from "./load.mjs";

const nat=value=>Number.isSafeInteger(value) && value>=0;
const distinct=e=>e?new Set(Object.values(e)).size:0;
const coverage=(proof,i,row)=>hash(JSON.stringify([proof.evidence,i,row.steps,row.updates,row.positive,row.both]));
const stamp=(proof,i,example)=>hash(JSON.stringify([proof.evidence,i,example]));

export function replyBalanceAudit(result,observed,sampled) {
  if (result?.status!=="proved") return;
  const checks=sampled.replyBalances=result.rows.map(r=>({
    steps:0,updates:r.changes.map(()=>0),positive:r.changes.map(()=>0),both:0
  }));
  return ({from,event,handled,next},prior,counts)=>{
    for (const [i,law] of result.rows.entries()) {
      const key="reply-balance("+i+")";
      const miss={check:"induction",reason:"Execution refutes a reply balance",
        from,event:event?.kind??null,target:next.tag,opening:law.opening};
      if (from===null) counts.set(key,{opening:observed(prior,law.opening),plus:0n,minus:0n});
      const history=counts.get(key);
      if (!nat(history?.opening)) return miss;
      let {opening,plus,minus}=history;
      const read=(fields,vars)=>{
        if (!Array.isArray(fields)) return;
        const ns=fields.map(k=>k===law.opening?opening:observed(vars,k));
        if (ns.every(nat)) return ns.reduce((n,v)=>n+BigInt(v),0n);
      };
      const matches=value=>value===BigInt(opening)+plus-minus && (!law.capped || value<=BigInt(opening));
      const stopped=law.carrier[next.tag]===null;
      if (from!==null && !matches(read(law.carrier[from],prior)) &&
          !(stopped && from===next.tag && !handled)) return miss;
      const index=handled?law.changes.findIndex(c=>c.from===from && c.event===event.kind && c.to===next.tag):-1;
      const row=checks[i];
      if (index!==-1) {
        const {field,sign}=law.changes[index],n=observed(prior,field);
        if (!nat(n) || stopped || ![1,-1].includes(sign)) return miss;
        if (sign>0) plus+=BigInt(n);
        else minus+=BigInt(n);
        row.updates[index]++;
        if (n>0) row.positive[index]++;
      }
      const balance=read(law.carrier[next.tag],{saved:next.value});
      if (!stopped && !matches(balance)) return miss;
      counts.set(key,{opening,plus,minus});
      row.steps++;
      if (plus && minus) {
        row.both++;
        // The search-wide counts can come from different branches. Only
        // illustrate amounts checked together on this one tracked prefix.
        // Prefer numbers a reader can distinguish over 1 + 1 − 1 = 1.
        if (index!==-1 && distinct(row.example)<4) {
          const example={opening,added:Number(plus),subtracted:Number(minus),balance:Number(balance)};
          if (Object.values(example).every(nat) && distinct(example)>distinct(row.example)) {
            row.example=example;
            row.exampleEvidence=stamp(result,i,example);
          }
        }
      }
      row.evidence=coverage(result,i,row);
    }
  };
}

export function checkedBalanceSample(result,i,row) {
  const law=result.rows[i];
  if (!nat(row?.steps) || !row.steps || !nat(row.both) || row.both>row.steps ||
      ![row.positive,row.updates].every(a=>Array.isArray(a) && a.length===law.changes.length && a.every(nat)) ||
      row.positive.some((n,j)=>n>row.updates[j]) || row.updates.reduce((a,b)=>a+b,0)>row.steps ||
      row.both && ![-1,1].every(s=>law.changes.some((c,j)=>c.sign===s && row.positive[j])) ||
      row.evidence!==coverage(result,i,row)) return;
  const sample={positive:row.positive,updates:row.updates,both:row.both};
  const e=row.example;
  if (row.both && e && row.exampleEvidence===stamp(result,i,e) &&
      [e.opening,e.added,e.subtracted,e.balance].every(nat) && e.added && e.subtracted &&
      (!law.capped || e.balance<=e.opening) &&
      BigInt(e.opening)+BigInt(e.added)-BigInt(e.subtracted)===BigInt(e.balance)) sample.example=e;
  return sample;
}
