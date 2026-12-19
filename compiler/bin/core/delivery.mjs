// The store rechecks both request and reply predicates against the
// retired row before the decision. A failed exchange is a veto. Never
// apply a receiver's predicates to its own outbound proposal.
import { relationCandidates } from "../model/induction.mjs";
import { and,holds } from "../model/induction-logic.mjs";
import { apply,project } from "./exchange.mjs";
import { choose,eq,fields,implies } from "./graph.mjs";
import { pending } from "./world.mjs";

const wire = type=>type === "boolean" ? "Bool" : type === "number" ? "Int" : "String";
const saved = (op,k)=>"@request/"+op+"/"+k;

export function delivery(graph) {
  const {world,plan} = graph;
  const registers = {}, held = new Map(), gates = new Map();
  for (const entry of plan.exchanges?.entries ?? []) {
    const {operation:op,reply,predicate:p} = entry;
    if (!reply || !entry.names.length || !p) continue;
    if (!world.tracked.has(op)) continue;
    gates.set(op+"::"+reply,entry);
    // With several siblings the count does not identify the retired
    // request. Use a free subject there. A later unique send can recover
    // exact identity. A local wait keeps the subject in the ticket.
    if (!world.exact || held.has(op)) continue;
    const shape = p.inputs.filter(x=>x.field.startsWith("request."));
    held.set(op,shape);
    for (const {field,type} of shape) registers[saved(op,field)] = {type:wire(type)};
  }

  function accepted(h,pre,fresh) {
    const e = gates.get(h.event);
    if (!e) return "true";
    const {operation:op,predicate:p} = e;
    const values = { ...project(pre,"start","context"), ...project(pre,"input","reply.value") };
    for (const {field,type} of held.get(op) ?? [])
      values[field] = choose(eq(pre[pending(op)],"1"),pre[saved(op,field)],fresh(wire(type)));
    // A possible queue prefix is existential here. The receiver checks
    // against the actual prefix. Forgetting it only enlarges admission.
    return apply(p,values,plan.strings,fresh)(and([p.request,p.answer]));
  }

  function move({r},pre,fresh) {
    const updates = {};
    for (const [op,shape] of held) {
      const sends = r.sends.filter(s=>s.operation === op).map(s=>({
        when:s.when, values:project(s.fields,"sent","request")
      }));
      for (const {field,type} of shape) {
        const name = saved(op,field);
        // When two become one we cannot know which survived. The
        // singleton after replacing a request uses the new value.
        let value = choose(eq(pre[pending(op)],"1"),pre[name],fresh(wire(type)));
        for (const s of sends) value = choose(s.when,s.values[field] ?? fresh(wire(type)),value);
        updates[name] = value;
      }
    }
    return updates;
  }

  function facts(state,numbers) {
    const result = [];
    const context = {...plan.context,...fields(state)};
    for (const [op,request] of held) {
      const shape = Object.fromEntries(request.map(({field,type})=>[saved(op,field),wire(type)]));
      const guesses = relationCandidates(context,shape,[],numbers,k=>Object.hasOwn(shape,k));
      // Try equalities to a caller field before bounds on individual
      // numbers. A long record must not starve the final field merely
      // because an earlier integer has many literal thresholds.
      const links = g=>g.op === "==" && Object.hasOwn(context,g.b);
      guesses.sort((a,b)=>Number(links(b))-Number(links(a)));
      for (const g of guesses.slice(0,128))
        result.push({name:`when unique ${g.a} ${g.op} ${g.b}`,
          test:v=>implies(eq(v[pending(op)],"1"),holds(v,g))});
    }
    return result;
  }
  const inputs = [...gates].map(([event,e])=>({
    event,rules:e.names,subject:held.has(e.operation) ? "stored when unique" : "unconstrained"
  }));
  return {registers,accepted,move,facts,inputs};
}
