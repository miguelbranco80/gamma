// Which requests remain on the books after two replies race? Start at
// one guarded launch. An enter cancels its sibling, even on re-entry.
// A stay preserves it here because explicit cancellation is excluded.
import { and, or } from "./induction-logic.mjs";
import { requireThat, wireKey } from "./load.mjs";
import { copy, input, link, orderCopies, orderInputs, saved, start } from "./order-formula.mjs";
import { rename } from "./source-prefix.mjs";

const remote = op => op?.mode==="read" || op?.mode==="write";
const normal = tag => !["TimedOut","UncertainCrash","Expired"].includes(tag);
const replies = (layout,s,i) => Object.keys(layout.operations[s.operation].replies).filter(normal)
  .map(tag => ({event:{kind:s.operation+"::"+tag,attemptId:i+1}}));

export function requestSeeds(plan,p,bounds,gaps) {
  const init = plan.handlers.filter(h=>h.from===null);
  if (init.length!==1) return [];
  const seeds = [];
  for (const [route,r] of init[0].routes.entries()) {
    if (r.sends.length!==2 || !r.sends.every(s=>s.when==="true" && remote(p.layout.operations[s.operation]))) continue;
    const handlers = plan.handlers.filter(h=>h.from===r.to && h.routes.some(t=>t.sends.length));
    if (!handlers.length) continue;
    const [left,right] = r.sends.map((s,i)=>replies(p.layout,s,i));
    for (const a of left) for (const b of right) {
      if (!handlers.some(h=>h.event===a.event.kind || h.event===b.event.kind)) continue;
      if (seeds.length>=bounds.groups) { gaps.add("request pairs"); return seeds; }
      seeds.push({route,state:r.to,pair:[a,b],path:[{}]});
    }
  }
  return seeds;
}

// Check all payload leaves against the independently generated wire
// schema. A missing term cannot justify equality, even on both sides.
function project(p,send,index) {
  const op = p.layout.operations[send.operation];
  requireThat(remote(op) && op.mode===send.kind && send.when==="true" && typeof send.timeout==="string" &&
    (Object.hasOwn(op.replies,"Expired") ? typeof send.safeUntil==="string" : send.safeUntil===undefined),
    "Incomplete request timing or unsupported send");
  const fields = Object.create(null);
  for (const [key,type] of Object.entries(send.shape)) {
    const name = key.split(".").slice(1).map(wireKey).join(".");
    const x = send.fields[key];
    requireThat(typeof x==="string" && !Object.hasOwn(fields,name),"Incomplete request fields");
    fields[name] = {type,term:rename(x,index)};
  }
  function complete(shape,path,depth) {
    if (depth>12) return false;
    if (typeof shape==="string") {
      if (Object.hasOwn(p.layout.types,shape)) return complete(p.layout.types[shape],path,depth+1);
      return fields[path.join(".")]?.type===shape;
    }
    if (shape?.[0]==="refined") return complete(shape[1],path,depth+1);
    return shape?.[0]==="record" && Object.entries(shape[1]).every(([k,x])=>complete(x,[...path,k],depth+1));
  }
  requireThat(complete(op.payload,[],0),"Request schema has an unsupported field");
  return {operation:send.operation,kind:send.kind,fields,timeout:rename(send.timeout,index),
    safeUntil:send.safeUntil && rename(send.safeUntil,index)};
}

function difference(a,b) {
  if (a.length!==b.length) return "true";
  const terms = [];
  const differ = (x,y)=>terms.push("(distinct "+x+" "+y+")");
  for (const [i,s] of a.entries()) {
    const t = b[i];
    if (s.operation!==t.operation || s.kind!==t.kind) return "true";
    differ(s.timeout,t.timeout);
    if (s.safeUntil) differ(s.safeUntil,t.safeUntil);
    for (const [key,v] of Object.entries(s.fields)) differ(v.term,t.fields[key].term);
  }
  return or(terms);
}

export function requestFormula(plan,p,seed,bounds) {
  const root = copy(plan.handlers.find(h=>h.from===null),0);
  const r = root.routes[seed.route];
  requireThat(root.routes.filter(t=>t.to===seed.state).length===1,"Ambiguous launch into this state");
  const {x,y,u,v} = orderCopies(plan,seed,bounds);
  requireThat([root,x,u].every(({h})=>h.ambient && !h.ambient.bind && !h.ambient.cancel && !p.machine.keyedReplies?.has(h.event)),
    "Unsupported attempt or cancellation");
  // Keep over-approximated cases for concrete search only.
  const restricted = !!(plan.gaps.length || p.layout.rules?.length ||
    Object.values(p.layout.operations).some(o=>o.mode==="emit" || o.mode==="local"));
  const base = and([root.domain,r.when,x.domain,u.domain,
    link(x.vars,u.vars,k=>start(k)||saved(k)||k==="now"),
    ...[x,u].flatMap(f=>[link(f.vars,root.vars,start),link(f.vars,r.updates,saved)]),
    "(<= 0 "+root.vars.now+" "+x.vars.now+")"]);
  function finish(first,second,opposite) {
    const sameReply = link(second.vars,opposite.vars,k=>input(k)||start(k)||k==="now");
    return first.routes.flatMap(f=>{
      const earlier = f.sends.map(s=>project(p,s,first.index));
      if (f.entered) return [{when:f.when,retired:true,sends:earlier}];
      requireThat(f.to===seed.state,"Unexpected stay target");
      return second.routes.map(s=>({
        when:and([f.when,second.domain,sameReply,link(second.vars,f.updates,saved),s.when]),
        retired:false,sends:[...(s.entered ? [] : earlier),...s.sends.map(c=>project(p,c,second.index))],
      }));
    });
  }
  const left = finish(x,y,u), right = finish(u,v,x);
  requireThat(left.length*right.length<=bounds.routes,"Too many resulting request combinations");
  const issued = [], different = [];
  for (const a of left) for (const b of right) {
    if (!a.sends.length && !b.sends.length) continue;
    const condition = and([a.when,b.when]);
    issued.push(condition);
    different.push(and([condition,difference(a.sends,b.sends)]));
  }
  const possible = and([base,or(issued)]);
  const mismatch = and([base,or(different)]);
  const args = orderInputs(plan,root,x,u,bounds);
  const small = args.variables.filter(v=>v.type!=="boolean").map(v=>
    "(<= 0 "+v.id+" "+(v.type==="number" ? 1 : args.variables.length)+")");
  return {launch:true,restricted,...args,prefer:and([args.instant,...small]),possible,different:mismatch,
    root,initial:r,first:[x,u],base,left,right,questions:[possible,mismatch]};
}
