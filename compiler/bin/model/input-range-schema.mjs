// The generated protocol is the denominator. A depth or width cutoff in
// the scalar projection must leave an open row even if another occurrence
// of precisely the same alias has a successful proof.
import {boundaries,mismatch,validate} from "./input-range-checks.mjs";
import {recordQueries} from "./input-range-records.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {examples} from "./sample-values.mjs";

const numbers=["Nat","Int","Instant","Duration","AttemptId"];
const wire=path=>path.split(".").map((k,i)=>!i || i===1 && path.startsWith("event.") ||
  k.startsWith("#") ? k : wireKey(k)).join(".");

export function inputInventory({layout,machine},{checks,records=[]}) {
  const {args,context,types,events}=layout, jobs=[], projected=new Map();
  const query=recordQueries(records);
  const callers=[...machine.inputs.events];
  mismatch(same(new Set(Object.keys(events)),new Set(callers)) &&
    Object.keys(context).every(k=>Object.hasOwn(args,k) && same(args[k],context[k])),
    "Inconsistent input channels");
  for (const q of checks) for (const field of q.paths) {
    const key=wire(field);
    mismatch(!projected.has(key),"Ambiguous input declaration "+field);
    projected.set(key,{field,q});
  }

  // A selected arm of a sum and every field of an ordinary record have
  // independent validators. A predicate over their parent may couple them.
  let work=2048;
  function visit(schema,event,key,steps=[],reason,depth=0) {
    requireThat(--work>=0 && depth<=16,"Recursive or oversized input inventory");
    if (schema===null) return;
    const type=schema;
    let assertion;
    while (typeof schema==="string" && Object.hasOwn(types,schema)) {
      requireThat(--work>=0,"Recursive or oversized input alias");
      const name=schema;
      schema=types[name];
      if (schema?.[0]==="refined") {
        assertion??=name;
        schema=schema[1];
      }
    }
    if (typeof schema==="string") {
      if (schema==="String" || schema==="Bool") return;
      requireThat(numbers.includes(schema),"Unsupported input primitive "+schema);
      const {q:scalar,field=key}=projected.get(key)??{};
      projected.delete(key);
      mismatch(!scalar || scalar.name===type && scalar.base===schema,"Different input declaration at "+field);
      const step=steps.at(-1);
      const q=step?.parent && scalar ? query(step.parent,step.fields,step.name,scalar) : scalar;
      if (!q) reason??=step?.parent ? "Refined parent "+step.parent : "No exact scalar projection for this path";
      const conditional=steps.some(s=>s.tag);
      const row={field,wire:key,event,type,base:schema,conditional,status:"open",
        ...assertion && {assertion},...q?.parent && {parent:q.parent},...reason && {reason}};
      jobs.push({row,steps,q});
      return;
    }
    const [kind,a,b]=schema;
    // Only the direct members of a completely translated record can
    // replace the scalar query. Never skip an enclosing refinement.
    const parent=steps.at(-1)?.parent ?? (kind!=="record" && assertion);
    if (parent) reason??="Refined parent "+parent;
    function child(value,suffix,step,problem=reason) {
      visit(value,event,key+"."+suffix,[...steps,step],problem,depth+1);
    }
    if (kind==="record") {
      for (const [name,t] of Object.entries(a)) child(t,name,{name,fields:a,parent:assertion});
    } else if (kind==="Option") child(a,"#Some",{tag:"Some"});
    else if (kind==="Result") {
      child(a,"#Ok",{tag:"Ok"});
      child(b,"#Err",{tag:"Err"});
    } else if (kind==="variants") {
      for (const [tag,t] of Object.entries(a)) child(t,"#as_"+tag,{tag});
    } else {
      requireThat(["List","Set","Map"].includes(kind),"Unknown input schema at "+key);
      const unsupported="Collection elements are outside this check";
      child(a,kind==="Map"?"#key":"#item",{},unsupported);
      if (kind==="Map") child(b,"#value",{},unsupported);
    }
  }

  for (const [name,t] of Object.entries(args)) {
    const role=Object.hasOwn(context,name)?"start":"init";
    visit(t,null,role+"."+name,[{name,fields:args}]);
  }
  for (const event of callers) visit(events[event],event,"event."+event);
  mismatch(!projected.size,"Scalar projection includes a foreign input field");
  return {jobs,callers};
}

// Construct the complete argument or event around a selected coordinate.
// In particular, a valid None cannot witness that Some has any payload.
export function replayInput(p,protocol,{row,steps},intervals) {
  let seed=intervals[0][0];
  for (const {name,fields,tag,parent} of steps.toReversed()) {
    if (tag) seed={tag,value:seed};
    else if (parent) seed={...p.recordExamples.get(parent),[name]:seed};
    else {
      const {[name]:_,...siblings}=fields;
      const [rest]=examples(p,["record",siblings],1);
      requireThat(rest,"No valid siblings for "+row.field);
      seed={...rest,[name]:seed};
    }
  }
  const event=row.event;
  const example=event===null ? {init:seed} : {event:{kind:event,payload:seed}};
  const path=steps.map(s=>s.tag?"value":s.name);
  const keys=event===null ? ["init",...path] : ["event","payload",...path];
  const last=keys.pop();
  function probe(value,accepted) {
    const input=structuredClone(example);
    const parent=keys.reduce((v,k)=>v[k],input);
    requireThat(Object.hasOwn(parent,last),"Missing input "+row.field);
    parent[last]=value;
    const result=validate(()=>event===null ? protocol.arguments(input.init) : protocol.event(input.event));
    mismatch(result.accepted===accepted,"Input validator differs at "+row.field+" = "+JSON.stringify(value));
    return {value,...result};
  }
  const probes=boundaries(intervals).map(({value,accepted})=>probe(value,accepted));
  probes.push(probe(0.5,false),probe("1",false));
  return {example,probes};
}
