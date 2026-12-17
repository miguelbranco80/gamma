// A later occurrence may replace the value supplied by the selected
// input. Keep that occurrence fixed and look for different subsequent
// writes. Neither a failed search nor a solver model proves a result.
import { advance } from "./decision-model.mjs";
import { compareExchange, contradictsExchange, exchangeValue, replayExchange } from "./exchange-replay.mjs";
import { continuationAssignment } from "./exchange-search.mjs";
import { and, or } from "./induction-logic.mjs";
import { same } from "./load.mjs";
import { query, rename } from "./source-prefix.mjs";

// When several branches lead to the same state, keep the choice of
// branch open. Each branch must bind its own saved values to the next
// handler. The caller can take a different branch in the second run.
function merge(h,routes) {
  if (!routes.length) return;
  const [first]=routes, choices=routes.filter(r=>r.entered===first.entered);
  const r=choices.length===1 ? first : {...first,when:"true",updates:{}};
  return {h,r,choices};
}

function trace(plan,p,g,bounds,stats) {
  const sample=g.row.example ?? g.row.pairs?.[0].before;
  if (!sample || sample.inputs.length>bounds.steps) return;
  const path=[];
  let previous;
  for (const [i,input] of sample.inputs.entries()) {
    if (stats.decisions>=bounds.decisions) return;
    stats.decisions++;
    const next=advance(p,previous,input).frame;
    const from=previous?.state.tag ?? null, event=input.event?.kind ?? null;
    const h=plan.handlers.find(x=>x.from===from && x.event===event);
    if (!h || !next) return;
    const step=i===sample.inputs.length-1 ? g.targets.find(t=>t.h===h && t.r.to===next.state.tag) :
      merge(h,h.routes.filter(r=>r.to===next.state.tag));
    if (!step) return;
    path.push(step);
    previous=next;
  }
  return {path,anchor:sample.anchor};
}

function option(plan,g,path,anchor,bounds) {
  const q=query(path,plan,bounds);
  const guards=[q.test,q.small], last=path.at(-1);
  // An already expired command cannot provide an adapter handoff.
  if (last.s.safeUntil) guards.push(rename("(< "+last.h.vars.now+" "+last.s.safeUntil+")",path.length-1));
  for (const [i,{choices}] of path.entries()) if (choices?.length>1) {
    const vars=path[i+1].h.vars;
    guards.push(or(choices.map(r=>and([rename(r.when,i),...Object.entries(r.updates).flatMap(([k,x])=>
      vars[k] ? ["(= "+rename(vars[k],i+1)+" "+rename(x,i)+")"] : [])]))));
  }
  q.test=and(guards);
  if (g.row.source==="caller") return {path,anchor,q};
  for (let i=anchor-1;i>=0;i--) {
    const s=g.issued.find(t=>path[i].choices?.includes(t.r));
    if (s) {
      q.test=and([q.test,rename(s.r.when,i)]);
      return {path,anchor,q,issue:i,request:s.s};
    }
    if (path[i].r.entered) break;
  }
}

// Use only event and state names from confirmed paths. The selected
// input may leave this state active, including by re-entry. Try a
// caller that can renew requests here and then a known suffix.
function paths(plan,g,traces,bounds) {
  const selected=traces.get(g), h=g.h;
  const self=merge(h,h.routes.filter(r=>r.to===h.from));
  if (!selected || !self) return [];
  const {anchor}=selected;
  const head=[...selected.path.slice(0,anchor),self];
  const resets=plan.handlers.filter(x=>x.from===h.from && plan.callers.includes(x.event))
    .flatMap(x=>x.routes.filter(r=>r.entered && r.to===h.from && r.sends.length).map(r=>merge(x,[r])));
  const seen=new Set(), tails=[];
  for (const [other,sample] of traces) if (other.row.operation===g.row.operation && sample) {
    const i=sample.path.findIndex(x=>x.h.from===g.h.from);
    if (i<1) continue;
    const tail=sample.path.slice(i), key=JSON.stringify(tail.map(t=>[t.h.event,t.r.to]));
    if (!seen.has(key)) { seen.add(key); tails.push(tail); }
  }
  tails.sort((a,b)=>a.length-b.length);
  const found=[];
  for (const reset of [...resets,undefined]) for (const tail of tails) {
    const path=reset ? [...head,reset,...tail] : [...head,...tail];
    if (path.length>bounds.steps) continue;
    const o=option(plan,g,path,anchor,bounds);
    if (o) found.push(o);
    if (found.length>=Math.min(2,bounds.prefixes)) return found;
  }
  return found;
}

function* questions(plan,g,groups,traces,bounds,stats,gaps) {
  const open=g.row.fields.filter(f=>f.status==="open").map(f=>f.name);
  // A same-decision comparison is also a valid suffix comparison.
  // Supply only its inputs and attempt numbers to fresh executions.
  const direct=groups.find(x=>x.h===g.h && x.row.scope==="same-decision" && x.row.operation===g.row.operation);
  for (const pair of direct?.row.pairs ?? []) if (pair.changed.some(k=>open.includes(k)))
    yield {direct:true,sides:[pair.before,pair.after].map(s=>({inputs:structuredClone(s.inputs),attempt:s.write.attemptId}))};
  const goals=open.map(k=>"sent."+k);
  let a,b;
  try { [a,b]=paths(plan,g,traces,bounds); }
  catch { gaps.add("continuation paths"); return; }
  if (!a) return;
  // First prefer identical histories through the selected occurrence.
  // Try to change every missing value together, then any one of them.
  const attempts=[[a,b??a,true,true],[a,b??a,true]];
  if (b) attempts.push([a,a,true],[b,b,true]);
  if (goals.length>1) attempts.push([a,b??a,false]);
  for (const [left,right,all,keepPrefix] of attempts) {
    if (stats.queries>=bounds.assignments) { gaps.add("continuation queries"); return; }
    stats.queries++;
    let candidate;
    try { candidate=continuationAssignment(plan,left,right,goals,bounds,all,keepPrefix); }
    catch { gaps.add("continuation solver"); return; }
    if (candidate) yield candidate;
  }
}

function record(p,row,before,after,q) {
  const match=compareExchange(before,after);
  if (!match) return;
  const changed=row.fields.filter(f=>{
    const left=exchangeValue(before,"sent."+f.name), right=exchangeValue(after,"sent."+f.name);
    return left!==undefined && right!==undefined && !same(left,right);
  });
  const conflict=f=>contradictsExchange(p,f.determinedBy,before,after);
  const wanted=q.change ? "conditional" : "open";
  if (!changed.some(f=>f.status===wanted || conflict(f))) return;
  const pairs=row.pairs ??= [];
  const samePrefix=same(before.inputs.slice(0,before.anchor+1),after.inputs.slice(0,after.anchor+1));
  const detail=q.change ? {from:"startVariation",change:q.change} :
    {from:"continuation",...(q.direct ? {sameDecision:true} : {queryDigest:q.digest})};
  const index=pairs.push({...match,before,after,samePrefix,changed:changed.map(f=>f.name),...detail})-1;
  for (const f of changed) if (f.status!=="disagreement" && (f.status!=="varies" || conflict(f))) {
    Object.assign(f,{status:conflict(f)?"disagreement":"varies",pair:index});
    delete f.reason;
  }
  return true;
}

export async function continueExchanges(plan,p,groups,bounds,gaps) {
  const pending=groups.filter(({row,records})=>row.later && !records.length && !row.sharedRecords?.length &&
    (row.example || row.pairs) && row.fields.some(f=>f.status==="open"));
  if (!pending.length) return;
  const stats={queries:0,assignments:0,decisions:0,guarded:0,rejected:0,replays:0,pairs:0};
  const traces=new Map();
  for (const g of groups) if (pending.some(x=>x.row.operation===g.row.operation)) {
    if (stats.decisions>=bounds.decisions) { gaps.add("continuation budget"); return stats; }
    try { traces.set(g,trace(plan,p,g,bounds,stats)); }
    catch { gaps.add("continuation trace"); }
  }
  const run=(g,side)=>replayExchange(p,g,{...side,checkAll:true},bounds,stats,gaps);
  for (const g of pending) for (const q of questions(plan,g,groups,traces,bounds,stats,gaps)) {
    if (stats.decisions>=bounds.decisions || stats.replays+2>bounds.replays || stats.assignments>=bounds.assignments) {
      gaps.add("continuation budget"); return stats;
    }
    stats.assignments++;
    const before=await run(g,q.sides[0]);
    if (!before) continue;
    const after=await run(g,q.sides[1]);
    if (after && record(p,g.row,before,after,q)) { stats.pairs++; break; }
  }
  return stats;
}

// A proof with matching starts or keys leaves a wider question.
// Change one starting string. It may also appear in a pair of later
// readings, or in a sibling reply before the selected occurrence.
// The selected event, timers and all attempt metadata stay untouched.
function* changeStart(p,row,sample) {
  const {inputs,anchor}=sample;
  const values=row.fields.filter(f=>f.status==="conditional").map(f=>exchangeValue(sample,"sent."+f.name));
  for (const [key,value] of Object.entries(inputs[0].init)) {
    if (typeof value!=="string" || value.length>2048 || !values.includes(value)) continue;
    const service=key===p.key, change={key,service};
    const initial=structuredClone(inputs);
    const alternate=JSON.stringify(["scope","request-2"]);
    initial[0].init[key]=service ? (value===alternate ? JSON.stringify(["scope","request-1"]) : alternate) : value+"x";
    yield {inputs:initial,change};
    if (service) continue;
    const paths=[];
    function visit(x,index,path) {
      if (paths.length>=24 || path.length>12) return;
      if (x===value) paths.push({index,path});
      else if (x && typeof x==="object")
        for (const [k,v] of Object.entries(x)) if (k!=="tag") visit(v,index,[...path,k]);
    }
    for (const [i,{event}] of inputs.entries())
      if (i && i!==anchor && !event.timerId && !/::(TimedOut|UncertainCrash|Expired)$/.test(event.kind))
        visit(event.payload,i,[]);
    for (const group of Map.groupBy(paths,x=>JSON.stringify(x.path)).values()) {
      const candidate=structuredClone(initial);
      for (const {index,path} of group) {
        const parts=["payload",...path], last=parts.pop();
        const parent=parts.reduce((o,k)=>o[k],candidate[index].event);
        parent[last]=initial[0].init[key];
      }
      yield {inputs:candidate,change};
    }
  }
}

export async function varyStarts(p,groups,bounds,gaps,spent) {
  const pending=groups.filter(({row,records})=>!records.length && !row.sharedRecords?.length &&
    (row.example || row.pairs) && row.fields.some(f=>f.status==="conditional"));
  if (!pending.length) return;
  const stats={assignments:0,decisions:0,guarded:0,rejected:0,replays:0,pairs:0};
  const budget={...bounds};
  for (const k of ["assignments","decisions","replays"]) budget[k]-=spent?.[k]??0;
  for (const g of pending) {
    const {row}=g;
    if (row.pairs?.length>=bounds.pairs+1) { gaps.add("start pairs"); continue; }
    const sample=row.pairs?.at(-1).before ?? row.example;
    if (Buffer.byteLength(JSON.stringify(sample.inputs))>32768) { gaps.add("start bytes"); continue; }
    const confirm=inputs=>replayExchange(p,g,{inputs,anchor:sample.anchor,attempt:sample.write.attemptId,
      checkAll:true},budget,stats,gaps);
    for (const q of changeStart(p,row,sample)) {
      if (stats.assignments>=budget.assignments || stats.replays+2>budget.replays ||
          stats.decisions>=budget.decisions) { gaps.add("start budget"); return stats; }
      stats.assignments++;
      const after=await confirm(q.inputs);
      if (!after || !same(after.inputs,q.inputs) || !compareExchange(sample,after)) continue;
      const before=await confirm(structuredClone(sample.inputs));
      if (before && same(before.inputs,sample.inputs) && record(p,row,before,after,q)) { stats.pairs++; break; }
    }
  }
  return stats;
}
