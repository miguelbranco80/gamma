// Compare an assembled value with a literal. A word can occur many times,
// and different words can be slices of the same target. Search only.
// Neither the choice of split nor an empty search supplies a proof.
import { fromRunner } from "./compare-probe.mjs";
import { inductionPlan } from "./induction.mjs";
import { same, wireKey } from "./load.mjs";
import { substitute, valid } from "./source-inputs.mjs";

export const limits = { units:4096, pieces:32, copies:48, visits:8192, answers:64, attempts:512 };
const number = id => /^\d+$/.test(id);

// Flatten only direct compiler appends. Keep the symbolic IDs, even when
// two fields happened to have the same initial concrete value.
export function equations(plan) {
  const words = new Map();
  for (const [out,a,b] of plan.joins ?? []) {
    const left = words.get(a) ?? [a], right = words.get(b) ?? [b];
    if (!left.length || !right.length || left.length+right.length>limits.pieces) words.set(out,[]);
    else words.set(out,[...left,...right]);
  }
  const seen = new Set(), rows = [];
  for (const [a,b] of plan.textComparisons ?? []) {
    const [join,literal] = number(a) ? [b,a] : [a,b];
    const pieces = words.get(join), target = plan.strings[literal];
    if (!pieces?.length || !number(literal) || target===undefined || target.length>limits.units) continue;
    const key = JSON.stringify([pieces,literal]);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({join,literal,pieces,target});
  }
  return rows;
}

export function* splits({pieces,target},strings,stats) {
  const assigned = new Map();
  function* match(index,at) {
    if (stats.visits>=limits.visits || stats.answers>=limits.answers) { stats.limited=true; return; }
    stats.visits++;
    if (index===pieces.length) {
      if (at===target.length) {
        stats.answers++;
        yield new Map(assigned);
      }
      return;
    }
    const id = pieces[index], fixed = number(id) ? strings[id] : assigned.get(id);
    if (fixed!==undefined) {
      if (target.startsWith(fixed,at)) yield* match(index+1,at+fixed.length);
      return;
    }
    let copies=0, free=0, size=target.length-at;
    for (const other of pieces.slice(index)) {
      if (other===id) { copies++; continue; }
      const word = number(other) ? strings[other] : assigned.get(other);
      if (word===undefined) free++;
      else size-=word.length;
    }
    // If no other word is free, length alone fixes the possible split.
    if (size<0 || (!free && size%copies)) return;
    for (let n=free?0:size/copies; n*copies<=size && !stats.limited; n++) {
      assigned.set(id,target.slice(at,at+n));
      yield* match(index+1,at+n);
      assigned.delete(id);
    }
  }
  yield* match(0,0);
}

// A saved scalar may be an exact copy from an earlier event or the
// initial arguments. Walk backwards through copies only. Keep all
// alternatives as hints and leave transformed data to the ordinary run.
function origins(plan,stats) {
  const fields=new Map(), prior=new Map();
  const slot=(tag,name)=>JSON.stringify([tag,name]);
  for (const h of plan.handlers) {
    for (const [name,id] of Object.entries(h.vars)) {
      if (h.shape[name]==="String" && !name.includes("#")) fields.set(id,{name,event:h.event,from:h.from});
    }
    for (const r of h.routes) for (const [name,id] of Object.entries(r.updates)) {
      const key=slot(r.to,name);
      if (!prior.has(key)) prior.set(key,new Set());
      prior.get(key).add(id);
    }
  }
  return function* inputs(id) {
    const pending=new Set([id]);
    for (const field of pending) {
      const x=fields.get(field);
      if (!x) continue;
      if (x.name==="saved" || x.name.startsWith("saved.")) {
        for (const src of prior.get(slot(x.from,x.name)) ?? []) {
          if (pending.size>=limits.copies) { stats.limited=true; break; }
          pending.add(src);
        }
      } else yield x;
    }
  };
}

export function textSplits(compiler,file,p) {
  return planSplits(inductionPlan(compiler,file,p.info.digest),p);
}

export function planSplits(plan,p) {
  const rows=equations(plan);
  if (!rows.length) return;
  const stats={equations:rows.length,visits:0,answers:0,limited:false};
  const inputs=origins(plan,stats), starts=[], events=new Map();
  for (const row of rows) for (const solution of splits(row,plan.strings,stats)) {
    const init={}, changes=new Map();
    for (const [id,text] of solution) for (const x of inputs(id)) {
      const [role,key]=x.name.split(".");
      if ((role==="start" || role==="init") && wireKey(key)!==p.key) init[x.name]=text;
      if (role==="input") {
        if (!changes.has(x.event)) changes.set(x.event,{});
        changes.get(x.event)[x.name]=text;
      }
    }
    if (Object.keys(init).length) starts.push(init);
    for (const [event,input] of changes) {
      if (!events.has(event)) events.set(event,[]);
      events.get(event).push(input);
    }
  }
  if (!starts.length && !events.size) return {stats};
  function* enrich(seeds) {
    for (const seed of seeds) {
      const {init,event}=seed;
      if (!fromRunner(event)) for (const assignment of init?starts:events.get(event.kind)??[]) {
        const next=init ? { ...seed,init:substitute(init,assignment,["start","init"]) } :
          { ...seed,event:{...event,payload:substitute(event.payload,assignment,["input"])} };
        if (!same(seed,next) && valid(p,next)) yield next;
      }
      yield seed;
    }
  }
  return {stats,enrich};
}
