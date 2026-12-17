import {same} from "./load.mjs";
import {checkedOrderingContrasts} from "./ordering-contrast.mjs";

const value=JSON.stringify;
const effect=r=>r.call ? "called the "+r.call.kind+" test adapter" :
  r.done ? "finished in "+r.state.tag : "left "+r.state.tag+" open";

function differences([a,b],separator) {
  const left=a.event.payload,right=b.event.payload;
  const fields=left && right && typeof left==="object" ?
    Object.keys(left).filter(k=>!same(left[k],right[k])).map(k=>k+" "+value(left[k])+separator+value(right[k])) : [];
  return fields.length ? fields.join(", ") : value(left)+separator+value(right);
}

function line({event,start,pair,runs:[x,y],change}) {
  const [a]=pair,data=differences(pair," / ");
  const init=Object.keys(start.init).length ? "Start "+value(start.init)+". " : "";
  const inputs=event+" at "+a.atMs+" ms · A and B differed on "+data+". ";
  const result="A then B "+effect(x)+". B then A "+effect(y)+".";
  const extra=effect(x)===effect(y) ? " "+change.path+" changed from "+value(change.before)+" to "+value(change.after)+"." : "";
  return init+inputs+result+extra;
}

export function orderingContrastLines(report,digest) {
  return checkedOrderingContrasts(report,digest).map(line);
}

export function shortOrdering(report,digest) {
  const [row]=checkedOrderingContrasts(report,digest);
  if (!row) return;
  const {event,pair,runs:[a,b],change}=row;
  const head="SQLite at "+pair[0].atMs+" ms · ";
  if (effect(a)!==effect(b)) {
    const label=r=>r.call?"test "+r.call.kind:r.state.tag+(r.done?"":" open");
    const example=head+event+" A/B · "+differences(pair,"/")+
      ". A then B → "+label(a)+". B then A → "+label(b)+".";
    if (example.length<=126) return example;
  }
  const line=effect(a)!==effect(b)
    ? head+"One order of two "+event+" inputs "+effect(a)+". The reverse "+effect(b)+"."
    : head+"Swapping two "+event+" inputs changed "+change.path+" from "+value(change.before)+" to "+value(change.after)+".";
  return line.length<=126 ? line : head+"Swapping two "+event+" inputs changed the "+
    (a.call || b.call ? "adapter call." : "public outcome.");
}
