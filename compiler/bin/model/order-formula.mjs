// Five copies of one source plan. Copy 0 starts the instance. Copies
// 1,2 receive A,B. Copies 3,4 receive B,A. An answer is identified by
// its original attempt, including when both operations have the same name.
import { and, or, numeric } from "./induction-logic.mjs";
import { requireThat, wireKey } from "./load.mjs";
import { rename } from "./source-prefix.mjs";

const eq = (x,y) => "(= " + x + " " + y + ")";
const neq = (x,y) => "(distinct " + x + " " + y + ")";
const saved = k => k==="saved" || k.startsWith("saved.");
const input = k => k==="input" || k.startsWith("input.");
const start = k => k.startsWith("start.");
const scalar = t => t==="Bool" ? "boolean" : t==="String" ? "string" : "number";

// Missing output terms must not make two states look equal. Check the
// complete wire shape independently of the compiler's scalar projection.
export function complete(p,s,r,variant) {
  if (!s?.terminal || !p.machine.terminalTags.has(s.tag) || r.sends.length) return false;
  const {layout,machine} = p;
  const fields = variant ? variant.shape : s.shape;
  const keys = new Map(Object.entries(fields).filter(([k])=>r.updates[k]!==undefined)
    .map(([k,t])=>[k.split(".").slice(1).map(wireKey).join("."),t]));
  function covers(shape,path,depth) {
    if (depth>12) return false;
    if (typeof shape==="string") {
      if (Object.hasOwn(layout.types,shape)) return covers(layout.types[shape],path,depth+1);
      const key = path.join(".");
      if (!["Int","Nat","Bool","String","Instant","Duration"].includes(shape)) return false;
      // Consume each projected variant field exactly once, with its declared type.
      return variant ? keys.get(key)===shape && keys.delete(key) : keys.has(key);
    }
    if (shape?.[0]==="refined") return covers(shape[1],path,depth+1);
    return shape?.[0]==="record" && Object.entries(shape[1]).every(([k,x])=>covers(x,[...path,k],depth+1));
  }
  let shape = layout.states[machine.version][s.tag];
  // Only a receipt route with a statically selected constructor supplies
  // this argument. Check its entire active payload against the wire type.
  if (variant) {
    const sum = typeof shape==="string" && layout.types[shape];
    if (sum?.[0]!=="variants" || typeof variant.tag!=="string" || !Object.hasOwn(sum[1],variant.tag) ||
        !Object.keys(fields).every(saved) || keys.size!==Object.keys(r.updates).length) return false;
    shape = sum[1][variant.tag];
  }
  return (shape===null || covers(shape,[],0)) && (!variant || !keys.size);
}

export function copy(h,index) {
  const term = x=>rename(x,index);
  const values = obj=>Object.fromEntries(Object.entries(obj).map(([k,x])=>[k,term(x)]));
  const routes = h.routes.map(r=>({...r,when:term(r.when),updates:values(r.updates)}));
  const bad = or(h.sites.map(s=>and([term(s.when),s.safe && !s.text ? "(not "+term(s.safe)+")" : "true"])));
  return {h,index,vars:values(h.vars),routes,bad,domain:and([term(h.domain),term(h.valid)])};
}

export function link(left,right,include) {
  return and(Object.entries(left).flatMap(([k,x])=>include(k) && right[k]!==undefined ? [eq(x,right[k])] : []));
}

// Later prefixes can still suggest witnesses. Do not use one sampled
// state as an assumption in a proof for all fresh starts.
function constants(plan,frame,vars) {
  const terms = [];
  for (const [key,x] of Object.entries(vars)) {
    if (!saved(key) && !start(key)) continue;
    const base = saved(key) ? frame.state.value : frame.context;
    const v = key.split(".").slice(1).reduce((o,k)=>o?.[wireKey(k)],base);
    if (typeof v==="boolean") terms.push(eq(x,v));
    if (Number.isSafeInteger(v)) terms.push(eq(x,v<0 ? "(- "+(-v)+")" : v));
    if (typeof v==="string" && plan.strings.includes(v)) terms.push(eq(x,plan.strings.indexOf(v)));
  }
  return and(terms);
}

export function orderCopies(plan,{pair,state},bounds) {
  const [a,b] = pair.map(({event})=>{
    const hs = plan.handlers.filter(h=>h.event===event.kind && h.from===state);
    requireThat(hs.length===1,"This pair needs two ordinary handlers.");
    return hs[0];
  });
  requireThat(a.routes.length*b.routes.length<=bounds.routes,"Too many combinations of answer routes.");
  return {x:copy(a,1),y:copy(b,2),u:copy(b,3),v:copy(a,4)};
}

export function orderInputs(plan,root,x,u,bounds) {
  const variables = [];
  for (const t of [root,x,u].filter(Boolean)) for (const [key,id] of Object.entries(t.vars)) {
    if (key==="now" || input(key) || (!t.index && (start(key)||key.startsWith("init."))))
      variables.push({id,field:t.index+":"+key,type:scalar(t.h.shape[key] ?? t.h.slots?.[key])});
  }
  requireThat(variables.length<=bounds.variables,"Too many input fields.");
  const instant = root ? and([eq(root.vars.now,0),eq(x.vars.now,0)]) : "true";
  const clock = root ? "(<= 0 "+root.vars.now+" "+x.vars.now+" "+bounds.elapsedMs+")" : "true";
  return {variables,strings:plan.strings,instant,clock};
}

export { saved, input, start };

export function orderFormula(plan,p,seed,bounds) {
  const {pair,state,frame,path} = seed;
  const {x,y,u,v} = orderCopies(plan,seed,bounds);
  const init = plan.handlers.filter(h=>h.from===null);
  const r = init[0]?.routes[0];
  const launch = path.length===1 && init.length===1 && init[0].routes.length===1 && r.to===state &&
    r.sends.length===2 && r.sends.every((s,i)=>s.when==="true" && s.operation===pair[i].event.kind.split("::")[0] &&
      pair[i].event.attemptId===i+1);
  const root = launch && copy(init[0],0);
  const issues = launch ? [init[0],x.h,u.h] : [];
  const restricted = !launch || plan.timers.length || plan.gaps.length || p.layout.rules?.length ||
    Object.values(p.layout.operations).some(o=>o.mode==="emit" || o.mode==="local") ||
    issues.some(h=>!h.ambient || h.ambient.cancel || h.ambient.bind || p.machine.keyedReplies?.has(h.event));
  const common = [x.domain,u.domain,link(x.vars,u.vars,k=>start(k)||saved(k)||k==="now")];
  if (launch) {
    common.push(root.domain,root.routes[0].when);
    for (const first of [x,u]) common.push(link(first.vars,root.vars,start),link(first.vars,root.routes[0].updates,saved));
  } else {
    common.push(constants(plan,frame,x.vars),constants(plan,frame,u.vars),eq(x.vars.now,frame.now));
  }
  const base = and(common);
  const stays = t=>!t.entered && t.to===state;
  const first = t=>or([t.bad,...t.routes.filter(r=>!stays(r) || r.sends.length).map(r=>r.when)]);
  // Both orders must preserve the sibling. Do not rely on the second
  // decision to rule out a first decision that could retire the pair.
  const unsafe = and([base,or([first(x),first(u),launch ? root.bad : "true"])]);
  function next(follow,previous,sameAnswer) {
    return and([follow.domain,link(follow.vars,sameAnswer.vars,k=>input(k)||start(k)||k==="now"),
      or(previous.routes.filter(stays).map(r=>and([r.when,link(follow.vars,r.updates,saved)])))]);
  }
  const ready = and([base,next(y,x,u),next(v,u,x)]);
  const states = new Map(plan.states.map(s=>[s.tag,s]));
  const unresolved = t=>or([t.bad,...t.routes.filter(r=>!complete(p,states.get(r.to),r)).map(r=>r.when)]);
  const unfinished = and([ready,or([unresolved(y),unresolved(v)])]);
  const possible = and([ready,...[y,v].map(t=>or(t.routes.map(r=>r.when)))]);
  const changes = [];
  for (const left of y.routes) for (const right of v.routes) {
    const fields = Object.entries(left.updates).flatMap(([k,x])=>right.updates[k]!==undefined ?
      [neq(x,right.updates[k])] : []);
    changes.push(and([left.when,right.when,left.to!==right.to ? "true" : or(fields)]));
  }
  const different = and([ready,or(changes)]);
  const readings = [x,u].every(t=>numeric(t.h.shape.input) && t.vars.input) ? {
    a:x.vars.input,b:u.vars.input,results:[...y.routes,...v.routes].map(r=>({
      when:r.when,tag:r.to,value:numeric(states.get(r.to)?.shape.saved) ? r.updates.saved : undefined
    }))
  } : undefined;
  return {launch,restricted:!!restricted,...orderInputs(plan,root,x,u,bounds),possible,different,readings,
    questions:[base,unsafe,possible,unfinished,different]};
}
