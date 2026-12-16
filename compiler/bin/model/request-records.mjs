// An assignment of one named type to another only suggests a comparison.
// Every leaf of the wire record needs an independently certified equation.
import { enforcedProgram } from "./compare-rules.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat,wireKey } from "./load.mjs";
import { leaves,project } from "./whole-record.mjs";
import { sampleRecords } from "./request-record-replay.mjs";

const schema = object=>["record",object];
const wire = k=>k.split(".").map(wireKey).join(".");
const entries = Object.entries;

// A record nested inside another ordinary record can be the useful unit.
// Avoid ambiguity, optional payloads and alternatives with different tags.
function named(layout,root,prefix) {
  const paths = new Map();
  let count = 0;
  function walk(t,path,depth) {
    requireThat(depth<=12 && ++count<=160,"Record correspondence budget exceeded");
    if (typeof t==="string") {
      if (!Object.hasOwn(layout.types,t)) return;
      const body = layout.types[t];
      if (body[0]==="record") paths.set(t,paths.has(t) ? null : path);
      return walk(body,path,depth+1);
    }
    if (t?.[0]==="record") for (const [k,v] of entries(t[1])) walk(v,path+"."+k,depth+1);
  }
  walk(root,prefix,0);
  return paths;
}

function matches(out,h,s,fields) {
  const on = out.rows.filter(r=>r.operation===s.operation && (r.scope==="operation" ||
    (r.scope==="handler" && r.from===h.from && r.event===h.event)));
  // Reject, for example, sent.copies + 1 == saved.copies.
  const claims = on.flatMap(r=>r.facts).filter(x=>x.op==="==" &&
    Object.keys(x).every(k=>["a","op","b"].includes(k)));
  for (const f of fields) {
    f.equal = claims.some(x=>x.a===f.a && x.b===f.b);
    if (!f.equal) {
      const sibling = claims.map(x=>x.a===f.a ? x.b : x.b===f.a ? x.a : undefined)
        .find(k=>k?.startsWith("sent.") && s.shape[k]===f.type);
      if (sibling) f.sibling = sibling;
    }
  }
}

function candidate(layout,h,s,name,request,source) {
  const fields = leaves(layout,name);
  const left = project(fields,s.fields,s.shape,request);
  const right = project(fields,h.vars,h.shape,source);
  const key = (prefix,term,shape)=> {
    const [actual,...rest] = Object.keys(shape).filter(k=>wire(k)===prefix+"."+wire(term.path));
    requireThat(actual && !rest.length,"Ambiguous field "+term.path);
    return actual;
  };
  const parts = [...fields].map(([path,type])=>({path,type,
    a:key(request,left.get(path),s.shape),b:key(source,right.get(path),h.shape)}));
  return {name,request,source,fields:parts};
}

function* comparisons(p,h,s,gaps) {
  const {layout,machine} = p, body = layout.operations[s.operation]?.payload;
  if (body?.[0]!=="record") return;
  const sent = named(layout,body,"sent");
  const roots = h.from===null ? [["init",schema(layout.args)]] :
    [["input",layout.events[h.event]],["saved",layout.states[machine.version][h.from]],["start",schema(layout.context)]];
  for (const [key,root] of roots) {
    if (!root) continue;
    const origins = named(layout,root,key);
    for (const [name,path] of sent) if (path && origins.get(name)) {
      try { yield candidate(layout,h,s,name,path,origins.get(name)); }
      catch(e) { gaps.add(e.message); }
    }
  }
  // The same spelling is useful for a scalar copied from the initial
  // arguments. No assumptions about equality or intent follow from it.
  const start = h.from===null ? "init" : "start";
  for (const [path,t] of entries(body[1])) {
    const a = Object.keys(s.shape).filter(k=>wire(k)==="sent."+path);
    const b = Object.keys(h.shape).filter(k=>wire(k)===start+"."+path);
    if (a.length!==1 || b.length!==1 || typeof t!=="string" || s.shape[a[0]]!==h.shape[b[0]]) continue;
    yield {request:"sent."+path,source:start+"."+path,
      fields:[{path:"",a:a[0],b:b[0],type:s.shape[a[0]]}]};
  }
}

export function recordQuestions(p,plan,out,gaps) {
  const groups = new Map();
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    const id = JSON.stringify([h.from,h.event,s.operation]);
    const group = groups.get(id) ?? {h,parts:[],rows:[]};
    groups.set(id,group);
    group.parts.push({r,s});
    if (group.parts.length>1) continue;
    const {from,event} = h, {operation,kind} = s;
    const lines = out.contexts.find(x=>x.from===from && x.event===event && x.operation===operation)?.lines;
    if (!lines) continue;
    for (const c of comparisons(p,h,s,gaps)) {
      matches(out,h,s,c.fields);
      group.rows.push({from,event,operation,kind,lines,...c,complete:c.fields.every(f=>f.equal)});
    }
  }
  return [...groups.values()].filter(x=>x.rows.length);
}

export async function requestRecords(compiler,file,facts) {
  const out = facts?.outgoing, gaps = new Set();
  if (facts?.status!=="proved" || !facts.digest || !facts.proof?.digest ||
      out?.status!=="analyzed" || !out.contexts.length || out.proof && out.proof.requires!==facts.proof.digest) return;
  const result = {digest:facts.digest,induction:facts.proof.digest,outgoing:out.proof?.digest,
    rows:[],traces:[],scope:"A complete match requires direct equalities for every leaf on every successful issue in this handler, from a fresh start. Examples are individual SQLite histories.",
    limits:"Selected unambiguous named records and equally named scalar arguments. No requirement to copy these fields is assumed. An unproved equality does not imply a difference. No delivery guarantee."};
  try {
    const plan = inductionPlan(compiler,file,facts.digest);
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===facts.digest,"Source changed during record analysis");
    const groups = recordQuestions(p,plan,out,gaps);
    if (!groups.length) return;
    result.rows = groups.flatMap(g=>g.rows);
    requireThat(out.proof || !result.rows.some(r=>r.fields.some(f=>f.equal)),"Missing equation certificate");
    await sampleRecords(compiler,file,p,plan,groups,result,gaps);
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) {
    result.status = "unverified";
    result.error = e.message.slice(0,240);
  }
  result.gaps = [...gaps];
  return result;
}
