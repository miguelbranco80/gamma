// The store rechecks both request and reply predicates against the
// retired row before the decision. A failed exchange is a veto. Never
// apply a receiver's predicates to its own outbound proposal.
import { relationCandidates } from "../model/relations.mjs";
import { and,holds } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { apply,project } from "./exchange.mjs";
import { choose,eq,fields,implies } from "./graph.mjs";
import { pending } from "./world.mjs";

const wire = type=>type === "boolean" ? "Bool" : type === "number" ? "Int" : "String";
const saved = (op,k,i)=>"@request/"+op+"/"+(i ? i+"/" : "")+k;

// For a long queue remember facts about every request, even the
// hidden ones. Use only immutable context and the argument of one
// send. A predicate mentioning a mutable saved value could stop being
// true without any new command arriving.
function common(context,shape,operation) {
  const fields = Object.fromEntries(shape);
  const numbers = [0,1,-1];
  const tests = relationCandidates(context,fields,[],numbers,k=>shape.has(k));
  for (const [a,t] of shape) if (t === "Int") tests.unshift({a,op:"!=",b:0});
  return tests.slice(0,32).map(p=>({
    flag:"@all/"+operation+"/"+p.a+" "+p.op+" "+p.b,
    test:v=>holds(v,p)
  }));
}

export function delivery({world,plan}) {
  const registers = {}, held = new Map(), gates = new Map();
  for (const entry of plan.exchanges?.entries ?? []) {
    const {operation:op,reply,predicate:p} = entry;
    if (!reply || !entry.names.length || !p || !world.tracked.has(op)) continue;
    gates.set(op+"::"+reply,entry);
    // Store the first few live requests in issue order. The length is
    // independent of this storage budget. Even a bad estimate must not
    // rule out later requests or force a reply to come from the prefix.
    if (!world.exact) continue;
    const width = world.capacities?.[op] ?? 4;
    if (!held.has(op)) held.set(op,{width,shape:new Map()});
    const {shape} = held.get(op);
    for (const {field,type:t} of p.inputs) if (field.startsWith("request.")) {
      const type = wire(t);
      requireThat(!shape.has(field) || shape.get(field) === type,"Inconsistent request field "+field);
      shape.set(field,type);
      for (let i=0;i<width;i++) registers[saved(op,field,i)] = {type};
    }
  }

  for (const [op,request] of held) {
    request.all = world.capacities ? [] : common(plan.context,request.shape,op);
    for (const {flag} of request.all) registers[flag] = {type:"Bool",initial:"true"};
  }

  // Pick one live index, shared by every field, every guard and every
  // outgoing edge. A timeout without its own rule still consumes a row.
  function admission(h,pre,fresh) {
    const op = world.retiring(h), requests = held.get(op);
    const index = requests && fresh("Int");
    const tests = index ? ["(<= 0 "+index+")","(< "+index+" "+pre[pending(op)]+")"] : [];
    const e = gates.get(h.event);
    if (e) {
      const p = e.predicate;
      const values = { ...project(pre,"start","context"), ...project(pre,"input","reply.value") };
      if (requests) for (const [field,type] of requests.shape) {
        let value = fresh(type);
        for (let i=requests.width-1;i>=0;i--)
          value = choose(eq(index,i),pre[saved(op,field,i)],value);
        values[field] = value;
      }
      // A true flag describes every previously issued request in
      // this state entry, including the one selected for this reply.
      for (const {flag,test} of requests?.all ?? [])
        tests.push(implies(pre[flag],test({...pre,...values})));
      // A queue prefix is existential here. Forgetting fields outside
      // the stored prefix can only enlarge the set of admitted replies.
      tests.push(apply(p,values,plan.strings,fresh)(and([p.request,p.answer])));
    }
    return {index,test:and(tests)};
  }

  function move(edge,pre,fresh,index) {
    const {h,r} = edge, updates = {};
    for (const [op,{width,shape,all}] of held) {
      const consumed = !r.entered && world.retiring(h) === op;
      // Entry discards all prior work. On stay shift the suffix left
      // after the chosen row. Import an unknown if the suffix was longer
      // than the visible prefix. Inactive slots need no initial value.
      for (const [field,type] of shape) for (let i=0;i<width;i++) {
        const key = saved(op,field,i);
        if (consumed) updates[key] = choose("(<= "+index+" "+i+")",
          pre[saved(op,field,i+1)] ?? fresh(type),pre[key]);
      }
      // Empty on entry. Deletion preserves any universal property.
      // Append keeps a flag only if the new row also satisfies it.
      for (const {flag} of all) updates[flag] = r.entered ? "true" : pre[flag];
      let length = world.retained(edge,pre,op);
      for (const s of r.sends) if (s.operation === op) {
        const fields = project(s.fields,"sent","request");
        for (const {flag,test} of all)
          updates[flag] = and([updates[flag],implies(s.when,test({...pre,...fields}))]);
        for (let i=0;i<width;i++) {
          const append = and([s.when,eq(length,i)]);
          for (const [field,type] of shape) {
            const key = saved(op,field,i);
            updates[key] = choose(append,fields[field] ?? fresh(type),updates[key] ?? pre[key]);
          }
        }
        length = "(+ "+length+" "+choose(s.when,"1","0")+")";
      }
    }
    return updates;
  }

  function facts(state,numbers) {
    const result = [];
    for (const [op,{shape,width,all}] of held) {
      for (const {flag} of all) result.push({a:flag,op:"==",b:true});
      const context = {...plan.context,...fields(state)};
      for (let i=0;i<width;i++) {
        const row = Object.fromEntries([...shape].map(([field,type])=>[saved(op,field,i),type]));
        const guesses = relationCandidates(context,row,[],numbers,k=>Object.hasOwn(row,k));
        // Try links to other fields before the many literal thresholds.
        const links = g=>g.op === "==" && Object.hasOwn(context,g.b);
        guesses.sort((a,b)=>Number(links(b))-Number(links(a)));
        for (const g of guesses.slice(0,128))
          result.push({name:`when live ${g.a} ${g.op} ${g.b}`,
            test:v=>implies("(> "+v[pending(op)]+" "+i+")",holds(v,g))});
        Object.assign(context,row);
      }
    }
    return result;
  }
  const inputs = [...gates].map(([event,e])=>{
    const {width,all} = held.get(e.operation) ?? {};
    return {event,rules:e.names,subject:width ? width === 1 ? "stored when unique" : "stored prefix" : "unconstrained",
      ...(width && {width}),...(all?.length && {universalCandidates:all.map(c=>c.flag)})};
  });
  return {registers,admission,move,facts,inputs};
}
