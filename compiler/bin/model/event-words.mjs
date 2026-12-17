// A scalar plan gives every text append a fresh unconstrained atom.
// Within ONE decision, identical ordered operands give identical results.
// Different operands may collide. Never invert this implication.
import {and} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {substitute} from "./source-inputs.mjs";

export function eventWords(plan,h) {
  if (!plan.joins.length) return h;
  const fields=new Map(Object.entries(h.vars).map(([k,v])=>[v,k]));
  const declared=new Set([...plan.smt.matchAll(/^\(declare-const (x\d+) Int\)$/gm)].map(m=>m[1]));
  const words=new Map(),first=new Map(),equal=[],seen=new Set();
  const parts=x=>{
    if (words.has(x)) return words.get(x)[2];
    if (fields.has(x) && /^(start|saved|input)(\.|$)/.test(fields.get(x)) &&
        !fields.get(x).includes("#") && h.shape[fields.get(x)]==="String")
      return [["field",fields.get(x),"string"]];
    if (/^\d+$/.test(x) && typeof plan.strings[x]==="string") return [plan.strings[x]];
  };
  for (const [out,left,right] of plan.joins) {
    requireThat(declared.has(out) && !seen.has(out) && !fields.has(out),"Ambiguous text atom");
    seen.add(out);
    const a=parts(left), b=parts(right);
    if (!a || !b || a.length+b.length>24) continue;
    const key=[left,right].map(k=>words.get(k)?.[1]??k).join(",");
    const prior=first.get(key);
    if (prior) equal.push("(= "+prior+" "+out+")");
    else first.set(key,out);
    words.set(out,["word",prior??out,[...a,...b]]);
  }
  return {...h,words,domain:and([h.domain,...equal])};
}

// The scalar solver can pick any string for an abstract append. Try
// matching a real event field to the concrete text. A candidate must
// still satisfy all guards and reproduce with the ordinary SQLite build.
export function* eventSamples(plan,step,frame,seeds) {
  if (!plan.joins.length || !plan.callers.includes(step.event)) { yield* seeds; return; }
  const h=eventWords(plan,plan.handlers.find(h=>h.from===step.from && h.event===step.event));
  const hints=new Map();
  for (const match of plan.smt.matchAll(/^\(define-fun t\d+ \(\) Bool \((?:=|distinct) (x\d+) (x\d+)\)\)$/gm)) {
    const [,a,b]=match;
    const [id,word]=h.words.has(a)?[b,a]:[a,b];
    if (!h.words.has(word)) continue;
    const key=Object.keys(h.vars).find(k=>h.vars[k]===id && h.shape[k]==="String" && /^input(\.|$)/.test(k));
    if (key) hints.set(key,h.words.get(word)[2]);
  }
  for (const input of seeds) {
    yield input;
    const {event}=input;
    const vars={input:event.payload,start:frame.context,saved:frame.state.value};
    for (const [key,parts] of hints) {
      const xs=parts.map(x=>typeof x==="string"?x:observed(vars,x[1]));
      if (!xs.every(x=>typeof x==="string") || xs.reduce((n,x)=>n+x.length,0)>4096) continue;
      const payload=substitute(event.payload,{[key]:xs.join("")},["input"]);
      yield {...input,event:{...event,payload}};
    }
  }
}

// Payloads returned from a helper can be projected as conditional
// values. Ask which direct copy holds on the selected route. The final
// solver check still compares every proposed assignment to its source.
export function branchReads(h,route,read,check) {
  const cache=new Map();
  return (term,type)=>{
    const direct=read(term,type);
    if (direct || !term || !/^t\d+$/.test(term)) return direct;
    const id=term+"/"+type;
    if (!cache.has(id)) {
      const keys=Object.keys(h.shape).filter(k=>!k.includes("#") && h.shape[k]===type && h.vars[k]).slice(0,12);
      const bad=check(keys.map(k=>and([route.when,"(distinct "+h.vars[k]+" "+term+")"])));
      const key=keys.find((_,i)=>bad[i]===false);
      cache.set(id,key ? {key} : undefined);
    }
    return cache.get(id);
  };
}
