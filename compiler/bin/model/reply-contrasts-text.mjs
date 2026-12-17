import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkedReplyContrasts} from "./reply-contrasts.mjs";
import {get,outcome,vars} from "./reply-contrasts-run.mjs";

const final=x=>x.after??x.example;
const value=x=>JSON.stringify(typeof x==="string" && x.length>60?x.slice(0,57)+"…":x);
function names(fields) {
  if (fields.length===1) return fields[0];
  const parent=k=>k.slice(0,k.lastIndexOf("."));
  const prefix=parent(fields[0]);
  const common=fields.every(k=>parent(k)===prefix);
  const parts=common?fields.map(k=>k.slice(prefix.length+1)):fields;
  return parts.slice(0,-1).join(", ")+" or "+parts.at(-1)+(common?" in "+prefix:"");
}

// Some handlers use the same tag for both results. Prefer a short text
// field that actually differs in the two saved states.
function destinations(base,other) {
  const a=final(base).state, b=final(other).state;
  if (a.tag===b.tag && a.value && b.value && typeof a.value==="object" && typeof b.value==="object") {
    const fields=Object.keys(a.value).filter(k=>typeof a.value[k]==="string" &&
      typeof b.value[k]==="string" && a.value[k] && b.value[k] && a.value[k]!==b.value[k]);
    const span=k=>a.value[k].length+b.value[k].length;
    const [field]=fields.sort((x,y)=>span(x)-span(y));
    if (field && value(a.value[field])!==value(b.value[field]))
      return [a,b].map(s=>"next."+field+" = "+value(s.value[field]));
  }
  return [base,other].map(x=>{
    const {state,queued,target}=outcome(x);
    if (x.after && queued.length) return state+" · sent "+queued.join(", ");
    if (a.tag===b.tag) return state+" · case "+(target+1);
    return state;
  });
}

export function replyContrastLines(report,digest,remote) {
  const rows=checkedReplyContrasts(report,digest,remote);
  if (!rows.length) return [];
  const lines=["SQLite examples · Same request and clocks. Changed one reply field at a time."];
  for (const {event,prompt,base,changes,kept,other} of rows) {
    const run=k=>changes.find(c=>c.field===k).run;
    const [first,second]=destinations(base,run(other[0]));
    const when=event+(base.after?" then "+base.after.input.event.kind:"");
    if (prompt.kind==="scalar") {
      lines.push("  "+when+" · reply matched "+prompt.against+" → "+first+". A different reply → "+second+".");
      continue;
    }
    lines.push("  "+when+" · "+prompt.field+" matched "+prompt.against+" → "+first);
    const [k]=kept;
    const a=value(get(vars(base),k)), b=value(get(vars(run(k)),k));
    const changed=names(kept)+(kept.length===1 && a!==b?" from "+a+" to "+b:"");
    const data=kept.some(k=>!same(final(base).state,final(run(k)).state));
    lines.push("    Same exit after changing "+changed+(data?" · saved values differed":""));
    for (const [label,fields] of Map.groupBy(other,k=>destinations(base,run(k))[1]))
      lines.push("    Changing "+names(fields)+" → "+label);
  }
  return lines;
}

// Prefer a sample with a visibly unchanged result. A second caller
// could show a different value on the same exit, so name only the fact
// that both executions actually share.
export function shortReplyContrast(report,digest,remote) {
  const rows=checkedReplyContrasts(report,digest,remote);
  for (const {event,prompt,base,changes,kept,other} of rows) {
    if (base.after) continue;
    const run=k=>changes.find(c=>c.field===k).run;
    const [a,b]=destinations(base,run(other[0]));
    if (a===b || [a,b].some(v=>v.includes("…") || v.includes(" · case "))) continue;
    if (prompt.kind==="scalar")
      return "SQLite · "+event+" · matched "+prompt.against+" → "+a+". Different → "+b+".";
    for (const key of kept) {
      if (!same(base.example.state,run(key).example.state)) continue;
      const x=get(vars(base),key), y=get(vars(run(key)),key);
      const change=typeof x==="number" && typeof y==="number"?" from "+x+" to "+y:"";
      return "SQLite · "+event+" · changing only "+key+change+" kept "+a+".";
    }
  }
}
