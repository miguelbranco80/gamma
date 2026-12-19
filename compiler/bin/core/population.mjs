// Exact closure of a finite overapproximation of request counts.
// Follow all routes without guessing payload values. A consumed reply
// needs live work, entry clears old work and each conditional issue is
// optional. As with every other guessed fact, certify on the real graph.
import { and,or } from "../model/induction-logic.mjs";

export function population(plan,tracked,replies,{limit=4,states=256}={}) {
  const ops = [...tracked], counts = new Map(), sizes = ops.map(()=>1);
  if (!ops.length) return;
  const queue = [{tag:null,vector:ops.map(()=>0)}];
  const handlers = new Map();
  for (const h of plan.handlers) {
    if (!handlers.has(h.from)) handlers.set(h.from,[]);
    handlers.get(h.from).push(h);
  }
  function record(tag,vector) {
    if (!counts.has(tag)) counts.set(tag,new Map());
    const known = counts.get(tag), key = vector.join("/");
    if (known.has(key)) return true;
    if (queue.length > states || vector.some(n=>n < 0 || n > limit)) return false;
    known.set(key,vector);
    vector.forEach((n,i)=>sizes[i] = Math.max(sizes[i],n));
    queue.push({tag,vector});
    return true;
  }
  for (const {tag,vector} of queue) for (const h of handlers.get(tag) ?? []) {
    const consumed = ops.indexOf(replies.get(h.event));
    if (consumed >= 0 && !vector[consumed]) continue;
    for (const r of h.routes) {
      const retained = vector.map((n,i)=>r.entered ? 0 : n-Number(i === consumed));
      let possibilities = [retained];
      for (const {operation,when} of r.sends) {
        const i = ops.indexOf(operation);
        if (i < 0 || when === "false") continue;
        const issued = possibilities.map(v=>v.with(i,v[i]+1));
        if (when === "true") possibilities = issued;
        else {
          const distinct = new Map([...possibilities,...issued].map(v=>[v.join("/"),v]));
          if (distinct.size > states) return;
          possibilities = [...distinct.values()];
        }
      }
      for (const after of possibilities) if (!record(r.to,after)) return;
    }
  }
  function fact(tag,pending) {
    const configurations = [...(counts.get(tag)?.values() ?? [])];
    if (!configurations.length) return [];
    return [{name:"live request configurations",test:vars=>or(configurations.map(v=>
      and(ops.map((op,i)=>"(= "+vars[pending(op)]+" "+v[i]+")"))))}];
  }
  return {capacities:Object.fromEntries(ops.map((op,i)=>[op,sizes[i]])),fact};
}
