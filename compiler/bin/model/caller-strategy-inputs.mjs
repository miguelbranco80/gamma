// Supply a caller value for every checkpoint, before assuming h.valid.
// A constant passes the generated validator. A copy comes from a live
// field with the very same declared type, or goes to its base type.
import {defineValues} from "../../../runtime/src/index.ts";
import {fixedTags,layoutCheck} from "./event-options.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {typeAt} from "./reply-result.mjs";
import {distinct,examples} from "./sample-values.mjs";
import {fault,substitute} from "./source-inputs.mjs";

const primitive=t=>["Bool","String","Int","Nat","Instant","Duration"].includes(t);
const datum=k=>k==="input" || k.startsWith("input.");
const num=n=>n<0?"(- "+-n+")":String(n);

// Keep the declared name at the leaf. Equal scalar projections alone
// would allow copying a plain String into a NonemptyString field.
function leaf(layout,roots,key) {
  const [role,...path]=key.split(".");
  let t=roots[role];
  for (const part of path) {
    const [kind,fields]=typeAt(layout,t,[]);
    if (kind==="Option" && part==="#Some") t=fields;
    else {
      requireThat(kind==="record" && Object.hasOwn(fields,wireKey(part)),"Missing caller field");
      t=fields[wireKey(part)];
    }
  }
  return t;
}

// One more distinct constant than the number of saved strings gives a
// total choice, even when every optional field is present. Never use
// this choice for a refined type. A String establishes no authority.
function freshChoice(h,field,t) {
  if (t!=="String") return [];
  const avoid=[];
  for (const [key,type] of Object.entries({...h.shape,...h.slots})) {
    if (type!=="String" || !/^saved(\.|$)/.test(key)) continue;
    if (!key.includes("#")) avoid.push({key});
    else if (key.includes(".#Some")) {
      const flag=key.split(".#Some")[0]+".#isSome";
      if (h.vars[flag]) avoid.push({key,flag});
    }
  }
  if (!avoid.length || avoid.length>8) return [];
  return [{field,avoid,choose:Array.from({length:avoid.length+1},(_,i)=>"sample-"+(i+1))}];
}

export function callerValues(p,plan,h,adaptive=false,when) {
  const {layout,machine}=p, input=layout.events[h.event];
  const roots={input,saved:layout.states[machine.version][h.from],start:["record",layout.context],now:"Instant"};
  layoutCheck(layout,h,roots,true);
  // Inline products have independent field validators. Do not infer a
  // relational record predicate from checks on its individual fields.
  requireThat(input===null || typeof input==="string" && primitive(typeAt(layout,input,[])) ||
    input?.[0]==="record" && Object.keys(input[1]).length &&
      Object.values(input[1]).every(t=>primitive(typeAt(layout,t,[]))),
    "Need a unit, scalar or flat caller record");
  requireThat(Object.keys(h.vars).every(k=>h.shape[k] || h.slots[k]) &&
    Object.keys({...h.shape,...h.slots}).every(k=>h.vars[k]) &&
    !Object.keys(h.slots).some(datum),"Incomplete caller input projection");
  const {check}=defineValues(layout.types);
  let choices=[[]];
  for (const [field,type] of Object.entries(h.shape)) if (datum(field)) {
    const t=leaf(layout,roots,field);
    const copies=Object.entries(h.shape).filter(([k,v])=>v===type && k!=="now" && !datum(k) &&
      (t===type || same(t,leaf(layout,roots,k)))).map(([from])=>({field,from}));
    // Only an unrefined caller field can try a neighbouring number.
    // The solver checks its range independently of the caller domain.
    const steps=when && when.op!=="==" && ["Nat","Int"].includes(t) && h.shape[when.key]===t?
      [1,-1].map(shift=>({field,from:when.key,shift})):[];
    const seeds=examples(p,t,4);
    const extra=type==="String"?plan.strings:plan.constants;
    const edges=when && ["Nat","Int"].includes(type)?[when.value,when.value+1,when.value-1]:[];
    const literals=distinct([...edges,...seeds,...extra]).filter(value=>{
      try { check(t,value,field); return true; }
      catch (e) { if (fault(e)) return false; throw e; }
    }).slice(0,12).map(value=>({field,value}));
    const last=k=>k.split(".").at(-1);
    if (adaptive) copies.sort((a,b)=>Number(last(b.from)===last(field))-Number(last(a.from)===last(field)));
    const alternatives=adaptive?[...freshChoice(h,field,t),...copies,...literals.slice(0,2)]:
      [...steps,...literals.slice(0,1),...copies,...literals.slice(1)];
    choices=alternatives.flatMap(a=>choices.map(xs=>[...xs,a])).slice(0,96);
  }
  return choices;
}

export function callerPins(h,values,strings) {
  function atom(s) {
    if (!strings.includes(s)) strings.push(s);
    return strings.indexOf(s);
  }
  return values.map(({field,value,from,avoid,choose,shift})=>{
    let term;
    if (avoid) {
      const names=choose.map(atom);
      term=names.slice(0,-1).reduceRight((rest,id)=>{
        const free=avoid.map(({key,flag})=>{
          const different="(distinct "+id+" "+h.vars[key]+")";
          return flag?"(=> "+h.vars[flag]+" "+different+")":different;
        });
        return "(ite (and "+free.join(" ")+") "+id+" "+rest+")";
      },names.at(-1));
    } else term=from?h.vars[from]:typeof value==="string"?atom(value):num(value);
    if (shift) term="(+ "+term+" "+num(shift)+")";
    return "(= "+h.vars[field]+" "+term+")";
  });
}

export function earliest(clock,{state,context}) {
  return clock.waitFor?Math.max(clock.min,observed({start:context,saved:state.value},clock.waitFor)):clock.min;
}

export function callerInput({event:kind,values,clock},{state,context},atMs) {
  requireThat(Number.isSafeInteger(atMs) && atMs>=earliest(clock,{state,context}) &&
    atMs<=clock.max,"Outside caller clock interval");
  const read=key=>observed({start:context,saved:state.value},key);
  const fields=Object.fromEntries(values.map(({field,value,from,avoid,choose,shift})=>{
    if (avoid) value=choose.find(x=>avoid.every(a=>read(a.key)!==x));
    if (from) value=read(from);
    if (shift) {
      value+=shift;
      requireThat(Number.isSafeInteger(value),"Outside caller numeric range");
    }
    return [field,value];
  }));
  const payload=substitute(undefined,fields,["input"]);
  return {atMs,event:{kind,...payload!==undefined && {payload}}};
}

// Independently check the full destination wire schema. Require all
// refined scalar results to be copies of equally typed, validated data.
// Handle one layer of Option, including a copied, possibly absent value.
export function destination(p,plan,h,r) {
  const {layout,machine}=p, states=layout.states[machine.version];
  const source={saved:states[h.from],input:layout.events[h.event],start:["record",layout.context],now:"Instant"};
  const target=plan.states.find(s=>s.tag===r.to), roots={saved:states[r.to]};
  layoutCheck(layout,target,roots,true,true);
  // A named variant must choose one fixed constructor and carry the
  // active primitive payload intact from a validated input.
  fixedTags(target,r,h,plan.strings);
  let budget=512;
  function simple(t) {
    requireThat(--budget>=0,"Large destination");
    if (typeof t==="string" && Object.hasOwn(layout.types,t)) return simple(layout.types[t]);
    if (t?.[0]==="Option") return simple(t[1]);
    if (t?.[0]==="variants" && Object.values(t[1]).every(v=>v===null || primitive(v))) return;
    if (t?.[0]==="record") return Object.values(t[1]).forEach(simple);
    requireThat(t===null || primitive(typeAt(layout,t,[])),"Unsupported destination refinement");
  }
  simple(roots.saved);
  const invalid=[];
  for (const [k,type] of Object.entries({...target.shape,...target.slots})) {
    if (k.includes(".#is_") || k.includes(".#as_")) continue;
    const term=r.updates[k], parent=k.split(".#Some")[0];
    const active=parent===k?"true":r.updates[parent+".#isSome"];
    if (active==="false") continue;
    requireThat(active && term,"Missing destination field");
    if (k.endsWith(".#isSome")) continue;
    const t=leaf(layout,roots,k);
    if (t!==type) {
      const from=Object.keys(h.vars).find(key=>h.vars[key]===term);
      requireThat(from && same(t,leaf(layout,source,from)),"Unconfirmed destination refinement");
      if (from.includes(".#Some")) {
        const flag=h.vars[from.split(".#Some")[0]+".#isSome"];
        requireThat(flag,"Unknown optional source");
        invalid.push("(and "+active+" (not "+flag+"))");
      }
    }
    if (type!=="String" && type!=="Bool") {
      const lo=["Nat","Duration"].includes(type)?"0":num(Number.MIN_SAFE_INTEGER);
      invalid.push("(and "+active+" (not (<= "+lo+" "+term+" "+Number.MAX_SAFE_INTEGER+")))");
    }
  }
  return {target,invalid};
}
