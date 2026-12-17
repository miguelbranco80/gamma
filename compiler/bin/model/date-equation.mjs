// State which transmitted times participate, even if another part of
// the record is outside the scalar projection.
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";

export const dateFields=s=>Object.entries(s.shape).filter(([k,t])=>t==="Instant" &&
  /^sent(?:\.\w+)+$/.test(k)).map(([k])=>k);

// An extreme must equal a member as well as bound every member.
export function dateLaw(s,fields,name) {
  const c=s.safeUntil;
  const terms=fields.map(k=>s.shape[k]==="Instant" && s.fields[k]);
  if (!c || !terms.every(Boolean)) return;
  const equal=t=>"(= "+c+" "+t+")";
  if (fields.includes(name)) return equal(s.fields[name]);
  requireThat(name==="minimum" || name==="maximum","Unknown date comparison");
  const op=name==="minimum" ? "<=" : ">=";
  return and([or(terms.map(equal)),...terms.map(t=>"("+op+" "+c+" "+t+")")]);
}

export function cutoffError(s,value) {
  const fields=dateFields(s), name=value.date;
  requireThat(fields.length>=2 && fields.length<=8 && same(value,{date:name,fields}),
    "Changed outgoing dates");
  const law=dateLaw(s,fields,name);
  requireThat(law,"Missing cutoff or date");
  return "(not "+law+")";
}

export function cutoffValue(r,check) {
  const [s]=r.sends;
  if (!s?.safeUntil) return;
  const fields=dateFields(s);
  if (fields.length<2 || fields.length>8 || !fields.every(k=>s.fields[k])) return;
  const proposals=["minimum","maximum",...fields].map(date=>({date,fields}));
  const wrong=check(proposals.map(v=>and([r.when,s.when,cutoffError(s,v)])));
  return proposals.find((_,i)=>!wrong[i]);
}
