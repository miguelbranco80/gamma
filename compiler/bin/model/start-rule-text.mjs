import {labeledCases} from "./decision-formula-text.mjs";
import {assignmentLines,duration,testText} from "./event-rule-text.mjs";
import {launchLines} from "./launch-fields.mjs";
import {checkedStart} from "./start-replay.mjs";
import {initialLines} from "./start-read.mjs";

// The separate launch report already lists stable request copies at
// every send. Retain all branch-specific assignments in the evidence.
function unseen(request,rows) {
  const known=rows.find(r=>r.operation===request.queue.operation && r.witness)?.stable??[];
  const values=request.values.filter(({field,value})=>!known.some(({a,b})=>
    field===a && Object.keys(value).length===1 && value.key===b.replace(/^init\./,"start.")));
  return {...request,values};
}

export function startRuleLines(e) {
  const r=e.startRules, digest=e.currentInduction?.digest;
  if (!r || !digest || digest!==r.digest) return [];
  if (r.status==="open") return ["Initial choices unresolved. "+r.error+"."];
  if (!checkedStart(r,digest)) return [];
  if (r.claim.direct) return initialLines(e,digest);
  const known=launchLines(e).length ? e.launchFields.rows : [];
  const lines=["Proved initial choices for starts that commit · L"+r.claim.line+". SQLite checked every case.",
    "  Start fields are the supplied arguments. Runtime checks or evaluation errors can prevent creation."];
  if (r.claim.boundary?.emits) lines.push("  Emissions are checked on examples only.");
  for (const [c,formula] of labeledCases(r.claim.cells)) {
    const when=formula ? formula[0].toUpperCase()+formula.slice(1) : c.condition ? c.condition.all ?
      "If "+c.condition.all.map(a=>testText(a)).join(" and ") : "Otherwise" : "Always";
    const effect=(c.terminal ? "finish in " : "enter ")+c.to+"."+(c.requests.length ? "" : " Queue no request.");
    lines.push("  "+when+(when.length+effect.length>112 ? "\n    → " : " → ")+effect);
    if (c.arm) lines.push("    Arm "+c.arm.event+" in "+duration(c.arm.delayMs)+".");
    for (const line of assignmentLines(c)) lines.push("    "+line);
    for (const q of c.requests) {
      lines.push("    Queue "+q.queue.operation+" ("+q.queue.kind+").");
      for (const line of assignmentLines(unseen(q,known))) lines.push("      "+line);
    }
  }
  return lines;
}
