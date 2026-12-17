// Independently solve one concrete integer allocation by clipping the
// sum, then the first amount. No search over competitors or SMT here.
import {evaluate} from "./decision-rule.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";

const min=(a,b)=>a<b?a:b, max=(a,b)=>a>b?a:b;
const number=x=>{
  requireThat(Number.isSafeInteger(x),"Missing integer on allocation replay");
  return BigInt(x);
};
function values(claim,vars,next) {
  const read=x=>number(evaluate(x,vars)), saved=field=>number(observed({saved:next},field));
  const [x,y]=claim.parts.map(p=>saved(p.field)), [a,b]=claim.parts.map(p=>read(p.limit));
  const t=read(claim.target),k=claim.capacity===undefined?a+b:read(claim.capacity);
  return {x,y,a,b,t,k,saved};
}

export function splitMatches(claim,vars,next) {
  const {x,y,a,b,t,k,saved}=values(claim,vars,next);
  if (a<0n || b<0n || k<0n) return false;
  const total=min(min(a+b,k),max(t,0n));
  const low=max(total-b,0n), high=min(total,a);
  const ideal={first:high,second:low,"balanced-first":(total+1n)/2n,"balanced-second":total/2n};
  if (!Object.hasOwn(ideal,claim.order)) return false;
  const chosen=min(max(low,ideal[claim.order]),high);
  const diff=claim.remainder;
  return x===chosen && y===total-chosen && (!diff || saved(diff.field)===BigInt(diff.sign)*(t-total));
}

// A failed hint is evidence only when the *stored* answer disagrees.
// Keep intermediate sums as decimal strings, even for safe operands.
export function splitDisagreement(question,vars,next) {
  const {claim,field,sign,violation}=question;
  const {x,y,a,b,t,k,saved}=values(claim,vars,next);
  const {parts,target,capacity}=claim;
  const fields=parts.map(p=>p.field);
  if (violation==="difference") {
    const actual=saved(field), expected=BigInt(sign)*(t-x-y);
    if (actual!==expected) return {violation,field,sign,fields,target,goal:String(t),
      amounts:[String(x),String(y)],actual:String(actual),expected:String(expected)};
  } else if (violation==="limits") {
    for (const [i,amount] of [x,y].entries()) {
      const value=i?b:a, {field,limit}=parts[i];
      if (amount<0n || amount>value) return {violation,fields:[field],actual:String(amount),
        limit:amount<0n ? 0 : limit,bound:String(amount<0n?0n:value),kind:amount<0n?"below":"above"};
    }
    if (capacity!==undefined && x+y>k) return {violation,fields,actual:String(x+y),
      limit:capacity,bound:String(k),kind:"above"};
  }
}
