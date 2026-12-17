// A launch validation result belongs to a declaration, not a field name.
// A caller can reuse it only through the very same scalar declaration,
// with no intervening variant or predicate on a containing record.
import {checkEarly} from "./early-input-run.mjs";
import {layoutCheck} from "./event-options.mjs";
import {numeric} from "./induction-logic.mjs";
import {limits} from "./launch-interval-proof.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {fault} from "./source-inputs.mjs";

const parts=field=>field.split(".").slice(1).map(wireKey);
const fromCaller=field=>field==="input" || field.startsWith("input.");

function declaration(types,root,field,base) {
  let t=root,refined=false;
  const resolve=()=>{
    while (typeof t==="string" && Object.hasOwn(types,t)) t=types[t];
  };
  for (const key of parts(field)) {
    resolve();
    requireThat(t?.[0]==="record" && Object.hasOwn(t[1],key),"Dependent opening field "+field);
    t=t[1][key];
  }
  const type=t;
  resolve();
  while (t?.[0]==="refined") {
    refined=true;
    t=t[1];
    resolve();
  }
  requireThat(typeof type==="string" && t===base &&
    (numeric(base) || !refined && ["String","Bool"].includes(base)),"Unsupported opening type at "+field);
  return {field,type,base,refined};
}

function intervals(row,inputs) {
  const {type,base,field,refined}=row;
  if (!refined) return [[base==="Nat"?0:Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]];
  const [match,other]=inputs.rows.filter(r=>r.name===type);
  requireThat(!other && match?.base===base && match.status==="proved" &&
    match.intervals?.length && match.proof?.digest && same(match.proof.expected,["sat","unsat","unsat"]) &&
    (fromCaller(field) || match.paths.includes(field)),"Missing exact declaration for "+field);
  requireThat(match.intervals.length<=limits.intervals && match.intervals.every(v=>
    Array.isArray(v) && v.length===2 && v.every(Number.isSafeInteger) && v[0]<=v[1]),
    "Invalid opening interval for "+field);
  return structuredClone(match.intervals);
}

export function openingInputs(p,init,caller,launch) {
  const {layout}=p, {args,context,types}=layout;
  const event=layout.events[caller.event];
  const extra=Object.fromEntries(Object.entries(args).filter(([k])=>!Object.hasOwn(context,k)));
  const start=["record",context];
  layoutCheck(layout,init,{now:"Instant",start,init:["record",extra]},true);
  layoutCheck(layout,caller,{now:"Instant",saved:"Instant",start,input:event},true);
  requireThat(!Object.keys(init.slots).length && !Object.keys(caller.slots).length,"Conditional opening fields");
  const entries=[
    ...Object.entries(init.shape).filter(([k])=>k!=="now"),
    ...Object.entries(caller.shape).filter(([k])=>fromCaller(k)),
  ];
  const rows=entries.map(([k,t])=>declaration(types,fromCaller(k)?event:["record",args],k,t));
  requireThat(rows.some(r=>fromCaller(r.field) && numeric(r.base)) &&
    rows.some(r=>!fromCaller(r.field) && numeric(r.base)),"Expected numeric launch and caller fields");
  if (launch || rows.some(r=>r.refined)) {
    const {evidence,...body}=launch??{};
    requireThat(body.status==="analyzed" && body.digest===p.info.digest && body.program?.digest===p.info.digest &&
      evidence===hash(JSON.stringify(body)),"Missing or changed launch validation");
  }
  const fields=rows.map(({field,type,base})=>({field,type,base}));
  const bounds=rows.flatMap((row,i)=>numeric(row.base)?[{...fields[i],intervals:intervals(row,launch)}]:[]);
  return {fields,bounds};
}

function accepts(check) {
  try { check(); return true; }
  catch (e) { if (fault(e)) return false; throw e; }
}

// Probe complete wire records, once with each leaf missing and then
// with both sides of every numeric boundary. No handler is run here.
export function probeOpening(protocol,{fields,bounds},{start,caller}) {
  return fields.map(({field})=>{
    const event=fromCaller(field), keys=parts(field);
    if (event) keys.unshift("payload");
    const last=keys.pop();
    function probe(value) {
      const target=structuredClone(event?caller.input.event:start.input.init);
      const parent=keys.reduce((v,k)=>v[k],target);
      requireThat(Object.hasOwn(parent,last),"No example for "+field);
      if (value===undefined) delete parent[last];
      else parent[last]=value;
      return accepts(()=>event?protocol.event(target):protocol.arguments(target));
    }
    checkEarly(!probe(),"Missing field accepted at "+field);
    const sets=bounds.find(b=>b.field===field)?.intervals??[];
    const numbers=new Set(sets.flatMap(([a,b])=>[a-1,a,b,b+1]));
    const results=Array.from(numbers,value=>{
      const accepted=probe(value);
      checkEarly(accepted===sets.some(([a,b])=>a<=value && value<=b),
        "Opening validator differs at "+field+" = "+value);
      return {value,accepted};
    });
    return {field,missingAccepted:false,results};
  });
}
