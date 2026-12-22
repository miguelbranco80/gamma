// Predicate abstraction at committed decision boundaries. A projected
// edge must be feasible locally. Its predecessor may have been reached
// with different hidden data, so a path still needs concrete replay.
import { and,or } from "../model/induction-logic.mjs";
import { hash,requireThat,same } from "../model/load.mjs";
import { occupied,second } from "./batch.mjs";
import { cube,enumerate } from "./enumerate.mjs";
import { not } from "./graph.mjs";
import { sent,translate } from "./policy.mjs";
import { premise,queries } from "./proof.mjs";
import { goal } from "./questions.mjs";
import { pending } from "./world.mjs";
import { instantiate } from "./predicates.mjs";

const issues = (op,n)=>"issued/"+op+"/"+n;
const trigger = name=>"trigger/"+name;
const response = name=>"response/"+name;

function thresholds(term,counts) {
  if (!Array.isArray(term)) return;
  if (term[0] === "sent" && Number.isSafeInteger(term[3]))
    counts.set(term[1],Math.min(8,Math.max(counts.get(term[1]) ?? 0,term[3])));
  for (const part of term.slice(1)) thresholds(part,counts);
}

function projection({model,qs,input},splits=[]) {
  const {graph,registers} = model;
  const {plan,world,states} = graph;
  requireThat(world.exact,"This temporal profile requires exact live requests");
  const waits = plan.replySchema.operations.filter(o=>world.local.has(o.operation));
  requireThat(waits.length <= 1,"More than one local port");
  const port = waits[0];
  const local = port && {...port,fair:input.declarations.some(d=>d.kind === "fair" && d.name === port.operation)};
  const operations = plan.replySchema.operations.filter(o=>world.remote.has(o.operation));
  // A declared reply applies to each state handling that event. Retain
  // the whole handler across request generation changes in a retry loop.
  const replies = input.declarations.filter(d=>d.kind === "fair" && d.name !== local?.operation)
    .flatMap(({name:event})=>{
      const [operation,tag] = event.split("::");
      const handled = plan.handlers.filter(h=>h.event === event &&
        !plan.replySchema.ignored.some(([s,e])=>s === h.from && e === event));
      requireThat(operations.some(o=>o.operation === operation && o.tags.includes(tag)) && handled.length,
        "Unmodeled fair reply "+event);
      return handled.map(h=>({state:h.from,event,operation}));
    });
  const timers = plan.timers;
  requireThat(!timers.some(t=>plan.callers.includes(t.event) ||
    plan.replySchema.deferred.some(([,event])=>event === t.event)),"Ambiguous timer ingress");
  const deferred = plan.replySchema.deferred;
  const deferredEvents = new Set(deferred.map(([,event])=>event));
  const handlers = plan.handlers.filter(h=>deferredEvents.has(h.event)).map(h=>[h.from,h.event]);
  const axes = new Map(), limits = new Map(), temporal = [], gaps = [];
  function axis(name,test) { axes.set(name,test); }
  const capacities = {};
  for (const op of world.remote) {
    const size = world.capacities?.[op] ?? 1;
    requireThat(Number.isSafeInteger(size) && size >= 1 && size <= 4,"Unsupported slot count");
    capacities[op] = size;
    axis(pending(op),(_,v)=>"(> "+v[pending(op)]+" 0)");
    for (let i=2;i<=size;i++) axis(pending(op)+"/"+i,(_,v)=>"(>= "+v[pending(op)]+" "+i+")");
  }
  if (local) axis(pending(local.operation),(_,v)=>"(= "+v[pending(local.operation)]+" 1)");
  if (timers.length) axis("@armed",(_,v)=>v["@armed"]);
  const worker = registers.includes(occupied);
  if (worker) for (const key of [occupied,second]) axis(key,(_,v)=>v[key]);
  for (const q of qs) {
    thresholds(q.term,limits);
    if (q.kind !== "liveness") continue;
    if (q.term?.[0] !== "leads") {
      gaps.push(q.id);
      continue;
    }
    const tests = q.term.slice(1).map(t=>(state,vars)=>translate(plan,state,vars,t));
    if (model.steps.some(s=>tests.some(test=>!test(states.get(s.r.to),s.post)))) {
      gaps.push(q.id);
      continue;
    }
    axis(trigger(q.id),tests[0]);
    axis(response(q.id),tests[1]);
    temporal.push({id:q.id,label:q.label,body:q.body});
  }
  for (const [op,max] of limits) if (registers.includes(sent(op)))
    for (let n=1;n<=max+1;n++) axis(issues(op,n),(_,v)=>`(>= ${v[sent(op)]} ${n})`);
  axis("terminal",s=>String(s.terminal));
  // Observe both truth values wherever a cut can apply. A path
  // separator is almost never a global invariant of the state.
  for (const [i,{tag,test}] of splits.entries())
    axis("split/"+i,(s,vars)=>s.tag === tag ? instantiate(test,vars) : "false");

  const vetoes = qs.filter(q=>q.kind === "enforce").map(q=>q.id);
  const shape = {operations,capacities,timers,worker,...(local && {local}),...(replies.length && {fairReplies:replies}),temporal,gaps,vetoes,fields:[...axes.keys()],
    counts:Object.fromEntries(limits),deferred,...(deferred.length && {handlers}),...(splits.length && {splits})};
  function observe(tag,values) {
    const state = states.get(tag);
    return [...axes.values()].map(test=>test(state,values));
  }
  function edge(step) {
    const {h,r,id} = step;
    const source = h.from === null ? [] : observe(h.from,step.pre);
    const dest = observe(r.to,step.post);
    const marks = new Map();
    // Each site is distinct. Conditionally issued work is a joint
    // observation with the source, successor and reply, never a guess.
    for (const [i,s] of r.sends.entries()) {
      requireThat(world.tracked.has(s.operation),"Unsupported send");
      marks.set((s.operation === local?.operation ? "post/" : "send/")+i+"/"+s.operation,s.when);
    }
    for (const [i,test] of r.localReplies.entries()) marks.set("answer/"+i,test);
    for (const q of qs) {
      if (!["invariant","enforce","batch","copy","before","window","witness"].includes(q.kind) ||
        q.unsupported || q.cases.some(c=>c.good === null)) continue;
      const at = q.cases.filter(c=>c.step?.id === id);
      if (at.length) marks.set((q.quantifier === "some" ? "witness/" : "bad/")+q.id,or(at.map(c=>goal(q,c))));
    }
    // The capacity is a proposal. Its actual bound must hold at both
    // ends of every step, independently of how it was discovered.
    const bounds = [...world.remote].flatMap(op=>(h.from === null ? [step.post] : [step.pre,step.post])
      .map(values=>"(<= 0 "+values[pending(op)]+" "+capacities[op]+")"));
    if (local) {
      // Prove the one-wait rule from the decisions. Entry may not
      // silently clear a ticket. Only its own answer can discharge it.
      const field = pending(local.operation);
      const reply = local.tags.some(tag=>h.event === local.operation+"::"+tag);
      const before = h.from === null ? "0" : step.pre[field], after = step.post[field];
      bounds.push("(<= 0 "+before+" 1)","(<= 0 "+after+" 1)");
      if (reply || r.entered) bounds.push("(= "+before+" "+Number(reply)+")");
      if (states.get(r.to).terminal) bounds.push("(= "+after+" 0)");
      if (!r.entered) for (const s of r.sends) if (s.operation === local.operation) bounds.push(not(s.when));
    }
    const fits = and(bounds);
    const meta = {edge:id,origin:h.from,event:h.event,line:r.line,entered:r.entered,destination:r.to};
    const guard = and([premise(model,step.node),step.guard]);
    return {meta,fits,premise:guard,terms:[...source,...dest,...marks.values()],
      source:source.length,marks:[...marks.keys()]};
  }
  return {shape,groups:model.steps.map(edge)};
}

function assemble({shape,groups},assignments) {
  const states = [], moves = [], seen = new Map();
  function intern(tag,flags) {
    if (tag === null) return 0;
    const cell = {tag,values:shape.fields.filter((_,i)=>flags[i])};
    const key = JSON.stringify(cell);
    if (!seen.has(key)) {
      states.push(cell);
      seen.set(key,states.length);
    }
    return seen.get(key);
  }
  for (const [i,{meta,source,marks}] of groups.entries()) {
    for (const bits of assignments[i].sort()) {
      const from = intern(meta.origin,bits);
      const to = intern(meta.destination,bits.slice(source));
      const offset = source+shape.fields.length;
      moves.push({...meta,from,to,marks:marks.filter((_,j)=>bits[offset+j])});
    }
  }
  return {shape,states,moves};
}

function flags(keys,selected) {
  const bits = keys.map(k=>selected.includes(k));
  requireThat(same(keys.filter((_,i)=>bits[i]),selected),"Unknown observation in temporal table");
  return bits;
}

export function validate(unit,table,out,splits=[]) {
  // Check the serialized table. A missing entry, changed timer,
  // substituted destination or omitted effect cannot remove a case.
  const {shape,groups} = projection(unit,splits);
  const {states,moves} = table;
  requireThat(same(shape,table.shape) && moves.length && states.length,"Missing or changed projection");
  const jobs = [], rows = [], used = new Set();
  requireThat(new Set(states.map(s=>JSON.stringify(s))).size === states.length,"Duplicate abstract state");
  let header = unit.model.header;
  function state(index,expected) {
    if (expected === null) {
      requireThat(index === 0,"Changed initial state");
      return [];
    }
    const cell = states[index-1];
    requireThat(Number.isInteger(index) && cell?.tag === expected,"Changed state tag");
    used.add(index);
    return flags(shape.fields,cell.values);
  }
  for (const [i,{meta,premise:pre,terms,fits,marks}] of groups.entries()) {
    const names = terms.map((term,j)=>{
      const key = "axis"+i+"_"+j;
      header += `(define-fun ${key} () Bool ${term})\n`;
      return key;
    });
    const accepted = [];
    for (const [j,m] of moves.entries()) if (m.edge === meta.edge) {
      const {from,to,marks:effects,...info} = m;
      requireThat(same(info,meta),"Changed decision label");
      const values = [...state(from,meta.origin),...state(to,meta.destination),...flags(marks,effects)];
      const match = cube(names,values);
      accepted.push(match);
      rows.push({id:"row/"+j,term:and([pre,match])});
    }
    jobs.push({id:"cover/"+meta.edge,term:and([pre,not(and([fits,or(accepted)]))])});
  }
  requireThat(rows.length === moves.length && used.size === states.length,"Unlisted row or state");
  const {answers,proof} = queries(header,[...jobs,...rows],"projection",out);
  requireThat(jobs.every((_,i)=>answers[i] === "unsat"),"Omitted transition or concurrent operation at "+
    jobs.find((_,i)=>answers[i] !== "unsat")?.id);
  requireThat(rows.every((_,i)=>answers[i+jobs.length] === "sat"),"Unjustified projected edge");
  return {proof,digest:hash(JSON.stringify(table))};
}

export async function finite(unit,out,options) {
  const product = projection(unit,options?.splits);
  const table = assemble(product,await enumerate(unit.model.header,product.groups,options));
  return {table,...validate(unit,table,out,options?.splits)};
}

export function cell(table,id) {
  const {shape,states} = table;
  const {tag,values} = states[id-1];
  const has = key=>values.includes(key);
  return {
    tag,armed:has("@armed"),terminal:has("terminal"),
    ...(shape.local && {waiting:has(pending(shape.local.operation))}),
    ...(shape.splits && {splits:shape.splits.flatMap((_,i)=>has("split/"+i) ? [i+1] : [])}),
    calls:shape.operations.flatMap(({operation:op})=>Array.from({length:shape.capacities[op]},(_,i)=>i)
      .filter(i=>has(pending(op)+(i ? "/"+(i+1) : ""))).map(()=>op)),
    tickets:shape.worker ? Number(has(occupied))+Number(has(second)) : undefined,
    counts:Object.fromEntries(Object.entries(shape.counts).map(([op,max])=>
      [op,Array.from({length:max+1},(_,i)=>i+1).filter(n=>has(issues(op,n))).length])),
    triggers:shape.temporal.filter(q=>has(trigger(q.id))).map(q=>q.id),
    responses:shape.temporal.filter(q=>has(response(q.id))).map(q=>q.id)
  };
}

// Rebind the chosen rows to the original terms for a single path query.
// Match all three parts jointly. Just selecting an edge by tag can lose
// the predicate that activated the response or an intervening answer.
export function rowFilter(unit,table) {
  const {shape,groups} = projection(unit,table.shape.splits);
  const byEdge = new Map(groups.map(g=>[g.meta.edge,g]));
  const state = i=>i ? flags(shape.fields,table.states[i-1].values) : [];
  const cache = new Map();
  return ({edge,row})=>{
    const m = table.moves[row-1];
    requireThat(m && m.edge === edge && byEdge.has(edge),"Inconsistent projected decision");
    if (!cache.has(row)) {
      const {terms,marks} = byEdge.get(edge);
      const match = [...state(m.from),...state(m.to),...flags(marks,m.marks)];
      requireThat(terms.length === match.length,"Incomplete row conditions");
      cache.set(row,cube(terms,match));
    }
    return cache.get(row);
  };
}
