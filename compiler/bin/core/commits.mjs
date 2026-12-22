// A condition can propose a state fact. It must also be a question on
// every matching commit, even if discovery discards that candidate.
import { requireThat } from "../model/load.mjs";
import { collect } from "./observe.mjs";
import { scalar,term } from "./terms.mjs";

function read(shape,values,key) {
  if (Object.hasOwn(shape,key)) {
    const declared = shape[key], atom = values[key];
    requireThat(["Nat","Int","Instant","Duration","Bool","String"].includes(declared) &&
      typeof atom==="string","No scalar projection for "+key);
    return {type:["Bool","String"].includes(declared) ? declared : "Int",term:atom};
  }
  return {type:"record",field:k=>read(shape,values,key+"."+k)};
}

const id = rule=>"check/"+rule.name;
export function commits(graph,rules) {
  const words = new Map(graph.plan.strings.map((s,i)=>[s,i]));
  const state = (tag,vars)=>read(graph.states.get(tag).shape,vars,"saved");
  function condition(rule,post,h,pre) {
    const env = new Map([["start",read(graph.plan.context,post,"start")]]);
    if (rule.event===null) env.set("saved",state(rule.to,post));
    else {
      env.set("after",state(rule.to,post));
      if (h.from!==null) env.set("before",state(h.from,pre));
      env.set("input",read(h.shape,pre,h.from===null ? "init" : "input"));
    }
    return scalar(term(rule.expr,env,{words}),"Bool",rule.line);
  }
  const matches = (rule,h)=>rule.from===h.from && rule.event===(h.event ?? "init");
  const descriptions = rules.map(rule=>{
    if (rule.event!==null) {
      const selected = graph.nodes.filter(n=>matches(rule,n.h));
      requireThat(selected.length===1 && selected[0].edges.every(e=>e.r.to===rule.to),
        id(rule)+" needs every exit of the named handler to enter or stay in "+rule.to);
    }
    return { id:id(rule),kind:rule.event===null?"stateInvariant":"postcondition",
      label:rule.name,line:rule.line,...(rule.spec && {spec:true}),from:rule.from,event:rule.event,to:rule.to,quantifier:"every" };
  });
  return {
    registers:{},
    facts:s=>rules.filter(r=>r.event===null && r.to===s.tag)
      .map(rule=>({name:id(rule),test:v=>condition(rule,v)})),
    move({ h,r },pre,_fresh,post) {
      const observations = rules.filter(rule=>rule.to===r.to && (rule.event===null || matches(rule,h)))
        .map(rule=>({ id:id(rule),good:condition(rule,post,h,pre) }));
      return {updates:{},observations};
    },
    questions:model=>collect(model,descriptions)
  };
}
