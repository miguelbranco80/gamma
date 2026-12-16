// A solver can use a label from the UI or the empty string as a
// perfectly good track name. Try one more concrete example with readable
// inputs. Only a new replay can tell whether the substitutions work.
import { comparePath } from "./bound-replay-store.mjs";
import { decision } from "./guided-replay.mjs";
import { valid } from "./source-inputs.mjs";

function rename(inputs,visible) {
  const labels=new Map(), names=new Map();
  function visit(value,field) {
    if (typeof value==="string") {
      // Leave compact literals alone. Different display fields can
      // accidentally share the same label in the solver's assignment.
      if (value && !/\s/.test(value) && !/^_*input--?\d+$/.test(value)) return value;
      const key=JSON.stringify([visible.has(field) ? field : "",value]);
      if (!labels.has(key)) {
        const n=(names.get(field)??0)+1;
        names.set(field,n);
        labels.set(key,field+"-"+n);
      }
      return labels.get(key);
    }
    if (Array.isArray(value)) return value.map(x=>visit(x,field));
    if (!value || typeof value!=="object") return value;
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==="tag" ? v : visit(v,k)]));
  }
  const result=inputs.map(input=>{
    if (input.init) return {...input,init:visit(input.init,"start")};
    const {event}=input;
    if (event.payload===undefined) return input;
    return {...input,event:{...event,payload:visit(event.payload,"value")}};
  });
  return labels.size ? result : undefined;
}

export async function namedExample(previous,current,change,x,bounds,plan) {
  if (!change.path?.startsWith("views.") || x.replays>=bounds.replays ||
      x.decisions+change.inputs.length>bounds.decisions) return;
  const visible=new Set(plan.handlers.flatMap(h=>h.routes.flatMap(r=>
    Object.keys(r.views?.fields??{}).map(k=>k.split(".").at(-1)))));
  const inputs=rename(change.inputs,visible);
  if (!inputs) return;
  try {
    let frame;
    const path=[];
    for (const input of inputs) {
      if (!valid(previous,input) || !valid(current,input)) return;
      x.decisions++;
      const next=decision(current,frame,input);
      if (!next.frame) return;
      frame=next.frame;
      path.push({input,steps:next.steps,queued:next.queued});
    }
    x.replays++;
    const other=await comparePath(previous,current,path);
    x.completed++;
    if (other && ["path","sharedInputs","atMs","event","previousState","currentState"]
      .every(k=>other[k]===change[k])) return {...other,namedInputs:true};
  } catch {
    // A literal, discriminant or guard can force a specific spelling.
    // Keep the entire original example, including the real output.
  }
}
