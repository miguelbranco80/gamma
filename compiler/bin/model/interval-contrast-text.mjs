import {checkedIntervalContrasts} from "./interval-contrast.mjs";
import {observed} from "./invariant-samples.mjs";

const label=key=>key.slice("start.".length);
const value=(run,key)=>observed({start:run.inputs[0].init},key);

function summary({lower,upper,reached,blocked}) {
  const name=({key})=>label(key)+" = "+value(blocked,key);
  return "SQLite entered "+blocked.states[0].tag+" with "+name(lower)+" and "+name(upper)+
    ". No such fresh start can reach "+reached.states.at(-1).tag+".";
}

function line(row) {
  const {lower,upper,key,field,reached,blocked}=row;
  const target=reached.states.at(-1).tag;
  return summary(row).replace(/^SQLite entered /,"Entered ")+" "+target+" requires "+label(lower.key)+(lower.op===">"?" < ":" ≤ ")+
    field+(upper.op==="<"?" < ":" ≤ ")+label(upper.key)+". Changing only "+label(key)+
    " to "+value(reached,key)+" reached "+target+" instead of "+blocked.states.at(-1).tag+" with the same later inputs.";
}

export function intervalContrastLines(report,digest) {
  return checkedIntervalContrasts(report,digest).map(line);
}

export function shortIntervalContrast(report,digest) {
  return checkedIntervalContrasts(report,digest).map(summary).find(s=>s.length<=126);
}
