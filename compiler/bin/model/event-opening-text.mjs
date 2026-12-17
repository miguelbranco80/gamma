import {checkedOpening} from "./event-opening.mjs";
import {duration} from "./event-rule-text.mjs";

export function relative(ms) {
  return "start time "+(ms<0?"− ":"+ ")+duration(Math.abs(ms));
}

export function ranges(intervals) {
  return intervals.map(([lo,hi])=>lo===hi?String(lo):lo+".."+hi).join(" or ");
}

export function openingLines(report,digest) {
  const c=checkedOpening(report,digest);
  if (!c) return report?.status==="open" && report.digest===digest
    ? ["Opening left open · "+report.error] : [];
  const fields=new Map();
  for (const {field,type,intervals} of c.bounds) {
    const key=type+" · "+ranges(intervals);
    if (!fields.has(key)) fields.set(key,[]);
    fields.get(key).push(field);
  }
  return [
    "Committed start → "+c.state+" without a request. Saved "+relative(c.cutoffMs)+". "+
      c.alarm+" due at "+relative(c.delayMs)+".",
    "Required integers at start and on "+c.caller+" when other inputs are valid. Ranges include both ends.",
    ...Array.from(fields,([type,names])=>"  "+names.join(", ")+" · "+type)
  ];
}
