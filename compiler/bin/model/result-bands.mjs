// Infer a range for each distinct label on one terminal decision.
// A printed range classifies actual results. It does not assert that
// the program can produce every integer between the endpoints.
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

const integer=n=>n<0?"(- "+-n+")":String(n);
const number=type=>["Int","Nat"].includes(type);
const contains=({lo,hi},n)=>(lo===null || n>=lo) && (hi===null || n<=hi);
const between=({lo,hi},term)=>and([
  ...lo!==null?["(<= "+integer(lo)+" "+term+")"]:[],
  ...hi!==null?["(<= "+term+" "+integer(hi)+")"]:[]
]);

// The constants and names in the expression are just hints. Ask which
// labels actually coexist with each interval, including negative values.
export function resultBands(c,r,terms,check) {
  const {field:label,values}=c.outcomes, {outputs}=c.equations;
  const cuts=new Set([0,1]), related=new Set();
  function visit(x) {
    if (Number.isSafeInteger(x)) {
      cuts.add(x);
      if (x<Number.MAX_SAFE_INTEGER) cuts.add(x+1);
    }
    if (!Array.isArray(x)) return;
    if (["ref","field"].includes(x[0])) related.add(JSON.stringify(x));
    else x.slice(1).forEach(visit);
  }
  visit(outputs.find(o=>o.field===label).formula);
  if ((cuts.size+1)*values.length>48) return;
  const points=[...cuts].filter(v=>v>Number.MIN_SAFE_INTEGER).sort((a,b)=>a-b);
  const ranges=[...points,null].map((v,i)=>({lo:i?points[i-1]:null,hi:v===null?null:v-1}));
  const candidates=outputs.filter(o=>number(o.type) && related.has(JSON.stringify(o.formula)));
  for (const {field} of candidates.slice(0,2)) {
    const hits=check(ranges.flatMap(range=>terms.map(test=>and([r.when,test,between(range,r.updates[field])]))));
    const intervals=[];
    for (const [i,range] of ranges.entries()) {
      const labels=values.filter((_,j)=>hits[i*terms.length+j]);
      if (labels.length>1) { intervals.length=0; break; }
      if (!labels.length) continue;
      const [value]=labels, prior=intervals.at(-1);
      if (prior && prior.value===value && prior.hi+1===range.lo) prior.hi=range.hi;
      else intervals.push({...range,value});
    }
    if (intervals.length===values.length && new Set(intervals.map(x=>x.value)).size===values.length)
      return {field,intervals};
  }
}

// Recheck equivalence against both original stored terms, independently
// of the suggested cuts, field names and the candidate query answers.
export function bandError(c,r,terms) {
  const {field,intervals}=c.bands;
  requireThat(c.equations.outputs.some(x=>x.field===field && number(x.type)) && r.updates[field] &&
    same(c.bands,{field,intervals}) && intervals.length===terms.length &&
    same(intervals.map(x=>x.value).sort(),[...c.outcomes.values].sort()),"Changed result ranges");
  const endpoint=n=>n===null || Number.isSafeInteger(n);
  return or(intervals.map((range,i)=>{
    const {lo,hi,value}=range;
    requireThat(same(range,{lo,hi,value}) && endpoint(lo) && endpoint(hi) &&
      (lo===null || hi===null || lo<=hi) &&
      (!i || lo!==null && intervals[i-1].hi!==null && intervals[i-1].hi<lo),"Invalid result range");
    const label=terms[c.outcomes.values.indexOf(value)];
    return "(distinct "+label+" "+between(range,r.updates[field])+")";
  }));
}

export function bandMatches(c,next) {
  const {field,intervals}=c.bands;
  const read=k=>observed({saved:next},k), n=read(field);
  return Number.isSafeInteger(n) &&
    intervals.every(x=>contains(x,n)===(read(c.outcomes.field)===x.value));
}

// For a narrow band containing zero try its nonzero edge. A label
// which accepts a one-unit discrepancy can otherwise look exact.
export function bandPreference(c,r,value) {
  if (!c.bands) return;
  const {field,intervals}=c.bands;
  const {lo,hi}=intervals.find(x=>x.value===value);
  if (lo===0 && hi===1 || lo===-1 && hi===0)
    return "(distinct "+r.updates[field]+" 0)";
}

export function bandLine(c,brief=false) {
  if (!c.bands) return;
  const name=field=>field.replace(/^saved\./,brief?"":"next.");
  const {field,intervals}=c.bands;
  const parts=intervals.map(({lo,hi,value})=>{
    const range=lo===null?"≤ "+hi:hi===null?"≥ "+lo:lo===hi?String(lo):lo+" to "+hi;
    return range+" → "+JSON.stringify(value);
  });
  return name(field)+" determines "+name(c.outcomes.field)+" · "+parts.join(" · ");
}
