// An inferred question, separate from a declared policy or evidence of
// authenticity. Compare the complete value at adjacent handoffs.
import { and,or } from "../model/induction-logic.mjs";
import { same } from "../model/load.mjs";
import { active,eq,fields,implies } from "./graph.mjs";
import { declaration,project } from "./exchange.mjs";
import { collect } from "./observe.mjs";

function signature(plan,operation,tag) {
  const e = declaration(plan,operation,tag);
  const values = e.predicate?.inputs.filter(v=>v.field === "reply.value" || v.field.startsWith("reply.value."));
  if (!values?.length) return;
  return Object.fromEntries(values.map(v=>["data"+v.field.slice("reply.value".length),v.type]));
}

function compatible(shape,prefix,expected) {
  const types = project(shape,prefix,"data");
  const actual = Object.keys(types);
  return same(actual.sort(),Object.keys(expected).sort()) && actual.every(k=>{
    const type = types[k];
    return expected[k] === (type === "String" ? "string" : type === "Bool" ? "boolean" : "number");
  });
}

function equal(shape,a,b) {
  const keys = Object.keys(shape);
  if (keys.some(k=>!a[k] || !b[k])) return null;
  return and(keys.map(k=>implies(active(a,k),eq(a[k],b[k]))));
}

// Ask whether a whole value survives in a direct return or a selected
// variant. Do not infer that every program wants to return the evidence.
function returned(state,post,shape,value) {
  if (!state.terminal) return null;
  const types = fields(state);
  const roots = new Set(["saved"]);
  for (const k of Object.keys(types)) {
    const variant = k.match(/^saved\.#as_\w+/);
    if (variant) roots.add(variant[0]);
  }
  const arms = [];
  for (const root of roots) {
    if (!compatible(types,root,shape)) continue;
    const copied = equal(shape,value,project(post,root,"data"));
    if (!copied) return null;
    arms.push(and([active(post,root),copied]));
  }
  return arms.length ? or(arms) : null;
}

export function copies(graph) {
  const {plan} = graph;
  const caller = plan.exchanges.task;
  const ports = plan.replySchema.operations.filter(o=>o.mode === "local" && o.tags.length === 1);
  const entries = ports.map(({operation,tags:[tag]})=>{
    const event = operation+"::"+tag, shape = signature(plan,operation,tag);
    const id = "copy/"+operation+"/"+(caller ? "return" : "reply");
    const label = caller ? "returns the entire local answer" : "forwards the entire input as the local answer";
    return {event,shape,description:{id,label,kind:"copy",quantifier:"every",operation,
      ...(!shape && {unsupported:"Unrepresented answer fields"})}};
  });
  function move({h,r},pre,_fresh,post) {
    const observations = [];
    for (const {event,shape,description:{id,operation}} of entries) {
      const input = shape && compatible(fields(h),"input",shape) && project(pre,"input","data");
      if (caller) {
        if (h.event === event)
          observations.push({id,when:"true",good:input ? returned(graph.states.get(r.to),post,shape,input) : null});
      } else {
        for (const [i,a] of (r.localAnswers ?? []).entries()) if (a.operation === operation) {
          observations.push({id,when:r.localReplies[i],good:input ?
            equal(shape,input,project(a.answer,"answer","data")) : null});
        }
      }
    }
    return {updates:{},observations};
  }
  return {registers:{},facts:()=>[],move,questions:m=>collect(m,entries.map(e=>e.description))};
}
