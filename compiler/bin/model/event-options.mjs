// Only one layer of Option. The wire schema is independent of the
// scalar projection's depth and width limits. Verify all leaves before
// suggesting that a whole payload was wrapped or retained.
import {and,or} from "./induction-logic.mjs";
import {valueAt,valueTerm} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same,wireKey} from "./load.mjs";

const marker=k=>k+".#isSome";
const payload=k=>k+".#Some";
const primitive=t=>["Nat","Int","String","Bool","Duration","Instant"].includes(t);
const label=k=>k.split(".").map(part=>part.startsWith("#")?part:wireKey(part)).join(".");
const sorted=xs=>xs.sort(([a],[b])=>a<b?-1:a>b?1:0);
const below=(shape,base)=>sorted(Object.entries(shape).filter(([k])=>k===base || k.startsWith(base+"."))
  .map(([k,t])=>[k.slice(base.length),t]));

export function layoutCheck(layout,row,roots,whole=false,variantValues=false) {
  const fields=[];
  let work=512;
  const empty=[];
  function visit(t,k,depth=0) {
    requireThat(--work>=0 && depth<=12 && fields.length<=128,"Event schema too large");
    if (typeof t==="string" && Object.hasOwn(layout.types,t)) visit(layout.types[t],k,depth+1);
    else if (t?.[0]==="refined") visit(t[1],k,depth+1);
    else if (t?.[0]==="record") {
      // A nested {} is a real property with no scalar leaves. A root
      // can be an empty context or an event with no arguments.
      const entries=Object.entries(t[1]);
      if (!entries.length && k.includes(".")) empty.push(k);
      for (const [name,v] of entries) visit(v,k+"."+name,depth+1);
    } else if (t?.[0]==="variants" && !k.includes("#") && (k==="saved" || k.startsWith("saved."))) {
      const tags=Object.entries(t[1]);
      requireThat(tags.length && (variantValues || tags.every(([,v])=>v===null)),"Only payload-free event results");
      for (const [tag,v] of tags) {
        fields.push([k+".#is_"+tag,"Bool"]);
        if (v!==null) visit(v,k+".#as_"+tag,depth+1);
      }
    } else if (t?.[0]==="Option" && !k.includes("#")) {
      fields.push([marker(k),"Bool"]);
      visit(t[1],payload(k),depth+1);
    } else fields.push([k,t]);
  }
  for (const [role,t] of Object.entries(roots)) if (t!=null) visit(t,role);
  const keys=Object.keys(row.slots);
  const projected=sorted(Object.entries({...row.shape,...row.slots}).map(([k,t])=>[label(k),t]));
  // A regular field assignment can still be useful when another value
  // is outside the scalar fragment. Keep every omitted wire path visible.
  if (!whole && !keys.length && !fields.some(([k])=>k.includes("#"))) {
    const names=new Set(projected.map(([k])=>k));
    requireThat(same(sorted(fields.filter(([k])=>names.has(k))),projected),"Ambiguous event projection");
    return [...empty,...fields.filter(([k])=>!names.has(k)).map(([k])=>k)];
  }
  requireThat(fields.every(([,t])=>primitive(t)),"Unsupported event payload");
  requireThat(!empty.length,"Empty record in optional projection");
  requireThat(keys.every(k=>k.includes("#")) && Object.keys(row.shape).every(k=>!k.includes("#")) &&
    same(sorted(fields),projected),"Incomplete or ambiguous optional projection");
  return [];
}

export function checkOptions(plan,{layout,machine},h,input=layout.events[h.event],standalone=false) {
  const states=layout.states[machine.version];
  const wrap=h.routes.some(r=>Object.keys(plan.states.find(s=>s.tag===r.to).slots).length ||
    r.sends.some(s=>Object.keys(s.slots).length));
  layoutCheck(layout,h,h.from===null ? {start:["record",layout.args],now:"Instant"} :
    {saved:states[h.from],input,
    start:["record",layout.context],now:"Instant"},wrap,standalone);
  requireThat(Object.keys(h.slots).every(k=>h.vars[k]),"Missing optional input term");
  const pair=optionRoots(h.slots).length===2;
  const omitted=new Map();
  for (const r of h.routes) {
    const variants=h.from===null ? h.routes.length===1 : standalone || !h.event.includes("::");
    const paths=layoutCheck(layout,plan.states.find(s=>s.tag===r.to),{saved:states[r.to]},pair,variants);
    for (const s of r.sends) paths.push(...layoutCheck(layout,s,{sent:layout.operations[s.operation].payload},pair));
    omitted.set(r,paths);
  }
  return omitted;
}

export const optionRoots=slots=>Object.keys(slots).filter(k=>k.endsWith(".#isSome")).map(k=>k.slice(0,-8));
const term=(r,k)=>k.startsWith("sent.") ? r.sends[0]?.fields[k] : r.updates[k];
const schema=(state,r)=>({...state.slots,...r.sends[0]?.slots});
const source=(h,x)=>Object.keys(h.vars).find(k=>h.vars[k]===x);

// A fixed enum is stronger than a set of independent Boolean flags.
// Require all projections, exactly one true, and no symbolic tag.
export function activeTags(state,r,h) {
  const slots=Object.keys(state.slots).filter(k=>k.includes(".#is_"));
  const tags=[];
  for (const [field,keys] of Map.groupBy(slots,k=>k.split(".#is_")[0])) {
    // The whole sum can survive a retry. Require identical constructors
    // and every payload projection, including inactive arms, on this stay.
    if (h?.event?.includes("::") && !r.entered && h.from===r.to && keys.every(k=>r.updates[k]===h.vars[k])) {
      const leaves=below(state.slots,field);
      requireThat(same(leaves,below(h.slots,field)) && leaves.every(([k])=>
        h.vars[field+k] && r.updates[field+k]===h.vars[field+k]),"Incomplete retained variant");
      tags.push({field,carry:true,leaves});
      continue;
    }
    const selected=keys.filter(k=>r.updates[k]==="true");
    requireThat(selected.length===1 && keys.every(k=>["true","false"].includes(r.updates[k])),
      "Missing or ambiguous enum result");
    tags.push({field,tag:selected[0].split(".#is_")[1]});
  }
  return tags;
}

// Single requests record a whole copied payload here. The ordered
// multi-request check proves its individual leaves with other fields.
export function fixedTags(state,r,h,strings) {
  const tags=[];
  for (const entry of activeTags(state,r,h)) {
    if (entry.carry) { tags.push(entry); continue; }
    const {field,tag}=entry;
    const target=field+".#as_"+tag;
    const leaves=below(state.slots,target);
    if (!leaves.length) { tags.push({field,tag}); continue; }
    // Only the active arm has a value. A retained payload must be a
    // complete copy of one present input, never the projection below
    // another optional or variant tag.
    const suffix=leaves[0][0],first=source(h,r.updates[target+suffix]);
    const from=first?.endsWith(suffix) ? first.slice(0,first.length-suffix.length) : null;
    if (from && !from.includes("#") && same(leaves,below({...h.shape,...h.slots},from)) &&
        leaves.every(([k])=>h.vars[from+k] && r.updates[target+k]===h.vars[from+k])) {
      tags.push({field,tag,from,leaves});
      continue;
    }
    // A reply can join its receipt to a saved record. Describe each
    // active leaf. No inactive constructor supplies a value here.
    requireThat(h.event?.includes("::"),"Unknown variant payload");
    const values=leaves.map(([suffix,type])=>{
      const term=r.updates[target+suffix],key=source(h,term);
      if (type==="String" && /^\d+$/.test(term) && typeof strings?.[term]==="string")
        return {suffix,type,value:{literal:strings[term]}};
      requireThat(key && !key.includes("#") && h.shape[key]===type,"Unknown variant payload");
      return {suffix,type,value:{key}};
    });
    tags.push({field,tag,values});
  }
  return tags;
}

const constructs=h=>h.from===null ? h.routes.length===1 : !h.event.includes("::");

export function suggestOptions(state,h,r,unknown,read) {
  const slots=schema(state,r), facts=[];
  for (const field of optionRoots(slots)) {
    const tag=term(r,marker(field)), target=payload(field), fields=below(slots,target);
    if (tag==="false") { facts.push({field,kind:"none"}); continue; }
    const suffix=fields[0]?.[0], first=source(h,term(r,target+suffix));
    // Rewrapping the payload on a Some branch may set the marker to
    // literal true. The proof must still establish the source is Some.
    const copy=optionRoots(h.slots).find(k=>tag===h.vars[marker(k)] ||
      h.event?.includes("::") && tag==="true" && first===payload(k)+suffix);
    const from=copy ? payload(copy) : first?.endsWith(suffix) ? first.slice(0,first.length-suffix.length) : null;
    if (from && fields.length && (copy || (tag==="true" && !from.includes("#"))) &&
        same(fields,below({...h.shape,...h.slots},from)) &&
        fields.every(([k])=>term(r,target+k) && term(r,target+k)===h.vars[from+k]))
      facts.push({field,kind:copy ? "copy" : "some",from:copy ?? from,leaves:fields});
    else if (read && constructs(h) && tag==="true" && fields.length) {
      // A new payload may project a subset of a larger input, combine
      // different records or compute a value. Describe every output leaf
      // explicitly. It would be wrong to call this a whole-record copy.
      const values=fields.map(([suffix,type])=>({suffix,type,value:read(term(r,target+suffix),type)}));
      if (values.every(v=>v.value)) facts.push({field,kind:"build",values});
      else unknown.push(field);
    } else unknown.push(field);
  }
  return facts;
}

// Absence needs an explicit tag. A copied None may have completely
// unrelated internal payload terms. Never compare those inactive terms.
export function optionErrors(state,h,r,c,{separatePayloads=false,strings}={}) {
  const tags=separatePayloads ? activeTags(state,r) : fixedTags(state,r,h,strings);
  requireThat(same(c.tags??[],tags),"Changed enum result");
  const slots=schema(state,r), bad=[];
  for (const {field,tag,from,leaves,values,carry} of c.tags??[]) {
    if (carry) {
      for (const [suffix] of leaves) bad.push("(distinct "+r.updates[field+suffix]+" "+h.vars[field+suffix]+")");
      continue;
    }
    const key=field+".#is_"+tag;
    for (const k of Object.keys(slots).filter(x=>x.startsWith(field+".#is_")))
      bad.push("(distinct "+r.updates[k]+" "+(k===key)+")");
    for (const [suffix] of leaves??[])
      bad.push("(distinct "+r.updates[field+".#as_"+tag+suffix]+" "+h.vars[from+suffix]+")");
    for (const {suffix,type,value} of values??[])
      bad.push("(distinct "+r.updates[field+".#as_"+tag+suffix]+" "+valueTerm(value,type,h,strings)+")");
  }
  const fields=optionRoots(slots);
  const options=c.options ?? [];
  requireThat(same(fields.sort(),[...options.map(o=>o.field),...c.unknown.filter(k=>fields.includes(k))].sort()),
    "Missing optional assignment");
  for (const {field,kind,from,leaves:expected,values} of options) {
    const tag=term(r,marker(field));
    requireThat(tag && slots[marker(field)]==="Bool","Missing optional output tag");
    if (kind==="none") { bad.push(tag); continue; }
    const copy=kind==="copy", target=payload(field), leaves=below(slots,target);
    if (kind==="build") {
      requireThat(!separatePayloads && constructs(h) && leaves.length && same(leaves,values.map(v=>[v.suffix,v.type])),
        "Incomplete optional construction");
      bad.push("(not "+tag+")");
      for (const {suffix,type,value} of values) {
        const x=term(r,target+suffix);
        requireThat(x,"Missing optional constructor field");
        bad.push("(distinct "+x+" "+valueTerm(value,type,h,strings)+")");
      }
      continue;
    }
    const input=copy ? payload(from) : from, present=copy ? h.vars[marker(from)] : "true";
    requireThat(typeof from==="string" && !from.includes("#") && (copy || kind==="some") &&
      present && (!copy || h.slots[marker(from)]==="Bool") &&
      leaves.length && same(leaves,expected) && same(leaves,below({...h.shape,...h.slots},input)),
      "Different optional schemas");
    const wrong=leaves.map(([k])=>{
      const x=term(r,target+k), y=h.vars[input+k];
      requireThat(x && y,"Missing optional field");
      return "(distinct "+x+" "+y+")";
    });
    bad.push("(distinct "+tag+" "+present+")",and([tag,present,or(wrong)]));
  }
  return bad;
}

export function optionRead(h,x,t) {
  const key=source(h,x);
  return (key?.includes(".#Some") || h.event?.includes("::") && key?.includes(".#as_")) &&
    h.slots[key]===t ? {key} : undefined;
}

export function readErrors(h,value,type,actual) {
  const {key}=value;
  const [root,arm]=key.split(".#as_");
  const tag=arm ? root+".#is_"+arm.split(".")[0] : marker(key.split(".#Some")[0]);
  requireThat(!arm || h.event?.includes("::") && !root.includes("#"),"Unsupported variant read");
  requireThat(same(value,{key}) && h.slots[key]===type && h.vars[key] && h.slots[tag]==="Bool" && h.vars[tag],
    "Missing optional source");
  return ["(not "+h.vars[tag]+")","(distinct "+actual+" "+h.vars[key]+")"];
}

// Simple predicates may test a marker. They cannot inspect a payload
// whose presence depends on a preceding short-circuit expression.
export function optionTests(h,condition) {
  const atoms=condition?.all ?? condition?.otherwise?.flat() ?? [];
  for (const a of atoms) for (const key of [a.left,a.right]) if (key?.includes("#"))
    requireThat((key.endsWith(".#isSome") || h.event?.includes("::") && /^saved(?:\.\w+)*\.#is_\w+$/.test(key)) &&
      h.slots[key]==="Bool" && h.vars[key] &&
      a.type==="Bool" && ["==","!="].includes(a.op) && (a.right || a.literal===true),
      "Unguarded optional predicate");
}

// Equality of two identically truncated records is insufficient.
function complete(value,leaves) {
  return !!leaves?.length && leaves.every(([suffix,t])=>{
    const v=observed({value},"value"+suffix);
    return t==="String" ? typeof v==="string" : t==="Bool" ? typeof v==="boolean" : Number.isSafeInteger(v);
  });
}

// Rebuild the whole wire value rather than accepting an output with
// extra fields left over from the source record.
function constructed(values,vars,tag="Some") {
  const rows=values.map(({suffix,value})=>({path:suffix.split(".").slice(1).map(wireKey),x:valueAt(value,vars)}));
  function build(at,rows) {
    if (rows[0].path.length===at) return rows[0].x;
    const parts=Map.groupBy(rows,r=>r.path[at]);
    return Object.fromEntries([...parts].map(([key,part])=>[key,build(at+1,part)]));
  }
  return {tag,value:build(0,rows)};
}

export function optionsMatch(c,vars,output) {
  for (const {field,tag,from,leaves,values,carry} of c.tags??[]) {
    if (carry) {
      const old=observed(vars,field);
      if (!old?.tag || !same(observed(output,field),old)) return false;
      continue;
    }
    if (values) {
      const result=observed(output,field);
      if (!complete(result?.value,values.map(v=>[v.suffix,v.type])) ||
          !same(result,constructed(values,vars,tag))) return false;
      continue;
    }
    const value=from && observed(vars,from);
    if (from && !complete(value,leaves)) return false;
    if (!same(observed(output,field),from ? {tag,value} : {tag})) return false;
  }
  const pick=c.selection;
  if (pick && (pick.inputs?.length!==2 || pick.outputs?.length!==2)) return false;
  if (pick && !pick.inputs.some(k=>{
    const x=observed(vars,k);
    return x?.tag==="Some" && complete(x.value,pick.leaves) &&
      pick.outputs.every(key=>same(observed(output,key),x.value));
  })) return false;
  return (c.options ?? []).every(({field,kind,from,leaves,values})=>{
    const after=observed(output,field);
    if (kind==="none") return same(after,{tag:"None"});
    if (kind==="build") return after?.tag==="Some" && complete(after.value,values.map(v=>[v.suffix,v.type])) &&
      same(after,constructed(values,vars));
    const before=observed(vars,from);
    if (before===undefined) return false;
    if (kind==="some") return complete(before,leaves) && same(after,{tag:"Some",value:before});
    return kind==="copy" && same(after,before) && (same(before,{tag:"None"}) ||
      (before?.tag==="Some" && complete(before.value,leaves)));
  });
}

// One common witness for the entire state AND request argument.
// Comparing each leaf separately would allow a mixture of two records.
// Equal bids do not identify a unique winner or its provenance.
export function selection(state,h,r) {
  const inputs=optionRoots(h.slots), s=r.sends[0];
  if (!s || inputs.length!==2 || !inputs.every(k=>k.startsWith("saved."))) return;
  const leaves=below(h.slots,payload(inputs[0]));
  if (!leaves.length || !leaves[0][0] || !same(leaves,below(h.slots,payload(inputs[1]))) ||
      !same(leaves,below({...state.shape,...state.slots},"saved"))) return;
  const args=new Set(Object.keys(s.shape).map(k=>k.split(".").slice(0,2).join(".")));
  const matches=[...args].filter(k=>same(leaves,below({...s.shape,...s.slots},k)));
  if (matches.length!==1) return;
  const outputs=["saved",matches[0]], fields=outputs.flatMap(k=>leaves.map(([suffix])=>k+suffix));
  if (fields.some(k=>!term(r,k))) return;
  const some=inputs.map(k=>{
    const tag=marker(k);
    requireThat(h.slots[tag]==="Bool" && h.vars[tag],"Missing selection marker");
    return and([h.vars[tag],...leaves.flatMap(([suffix])=>{
      const x=h.vars[payload(k)+suffix];
      requireThat(x,"Missing selection value");
      return outputs.map(path=>"(= "+term(r,path+suffix)+" "+x+")");
    })]);
  });
  return {claim:{inputs,outputs,leaves},fields,bad:"(not "+or(some)+")"};
}
