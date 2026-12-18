// Swapping complete terminal answers is stronger than making one
// field differ. Entry claims and preferences are unnecessary.
import {same} from "./load.mjs";
import {change} from "./receipt-run.mjs";

const scalar=x=>Number.isSafeInteger(x) || ["boolean","string"].includes(typeof x);
function fields(value,path=[],out=[]) {
  if (scalar(value)) out.push({path,value});
  else if (value && typeof value==="object" && !Array.isArray(value) && path.length<5 &&
           !Object.hasOwn(value,"tag")) {
    for (const k of Object.keys(value)) {
      if (out.length>=16) break;
      fields(value[k],[...path,k],out);
    }
  }
  return out;
}

function alternatives(a,b) {
  if (a!==b) return [b];
  if (typeof a==="boolean") return [!a];
  if (typeof a==="string") return a===""?["other"]:["",a+"-other"];
  return [a+1,a-1].filter(Number.isSafeInteger);
}

function edit(inputs,path,value) {
  const changed=structuredClone(inputs);
  let parent=changed.at(-1).event,key="payload";
  for (const part of path) {parent=parent[key];key=part;}
  parent[key]=value;
  if (same(change(inputs,changed,true)?.path,[String(inputs.length-1),"event","payload",...path])) return changed;
}

// A reply flag can matter without a corresponding request field or a
// short entry condition. Try exactly one flip in the last reply.
export function* flagEdits({inputs}) {
  const event=inputs.at(-1).event;
  for (const {path,value} of fields(event.payload)) {
    if (typeof value!=="boolean") continue;
    const changed=edit(inputs,path,!value);
    if (changed) yield {changed,field:path.join(".")||"reply",before:value};
  }
}

export function* reversalEdits({inputs,calls}) {
  const call=calls.at(-1),event=inputs.at(-1).event;
  if (call.attemptId!==event.attemptId || call.claimGen!==event.claimGen ||
      call.kind!==event.kind.split("::")[0]) return;
  const pool=fields(call.payload),keys=fields(event.payload);
  const choices=keys.flatMap(k=>pool.filter(t=>typeof k.value===typeof t.value)
    .map(t=>({k,t,named:Number(k.path.length>0 && k.path.at(-1)===t.path.at(-1))})));
  for (const {k,t} of choices.sort((a,b)=>b.named-a.named)) {
    for (const v of alternatives(k.value,t.value)) {
      const changed=edit(inputs,k.path,v);
      if (changed) yield {changed,field:["reply",...k.path].join("."),before:k.value,after:v,
          sent:["sent",...t.path].join("."),value:t.value};
    }
  }
}

export function reversalLines(p,d) {
  const {event,atMs}=p.inputs.at(-1),view=p.path.slice(6);
  const {sent,value,field,before,after}=p.reversed;
  if (before===after || value!==before && value!==after) return [];
  const [a,b]=[d.before,d.after].map(x=>JSON.stringify(x));
  const eq=value===before?" = ":" ≠ ";
  const clock=p.adjustedClock?" (waited for timeout)":"";
  return ["SQLite · "+event.kind+" at "+atMs+" ms"+clock+" · "+field+eq+sent+" · "+view+" "+a+" → "+b+".",
    "Changing only "+field+(value===before?" to differ from ":" to match ")+sent+" reversed the answers · "+b+" → "+a+"."];
}
