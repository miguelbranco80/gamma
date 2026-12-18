import {checkedLossAnswers,checkedLossDetails} from "./loss-answer-proof.mjs";
import {checkedAnswers} from "./read-answers.mjs";

export function lossExclusions(e,digest) {
  const x=e.lossAnswers;
  if (!x || e.currentInduction?.status==="contradicted" ||
      e.currentExecutions?.program?.digest!==digest ||
      x.reads && (e.readSafety?.evidence!==x.reads || !checkedAnswers(e.readSafety,digest).length)) return [];
  return checkedLossAnswers(x,digest);
}

export function lossAnswerLines(e,digest) {
  const x=e.lossAnswers;
  if (x?.digest===digest && x?.status==="unverified")
    return ["Terminal answers after a write timeout or crash left open · "+x.error];
  const rows=lossExclusions(e,digest);
  if (!rows.length) return [];
  const excluded=rows.filter(x=>x.excluded);
  const lines=["Terminal answers after a settled write loss · "+excluded.length+" of "+rows.length+
    " selected values ruled out. Other values remain open."];
  for (const [op,group] of Map.groupBy(excluded,x=>x.operation)) {
    const loss=group[0].losses.map(s=>s.slice(op.length+2)).join(" or ");
    const fields=Map.groupBy(group,({selector:s})=>s.state?"terminal state":[s.view,...s.path].join("."));
    for (const [name,items] of fields) {
      const labels=items.map(({selector:s})=>JSON.stringify(s.state??s.literal));
      lines.push("  After "+op+" settles as "+loss+", "+name+" cannot finish as "+labels.join(" or ")+".");
    }
  }
  for (const {operation,losses,when,then,events,proved} of checkedLossDetails(x,digest)) {
    if (!proved) continue;
    const loss=losses.map(s=>s.slice(operation.length+2)).join(" or ");
    const input=events.filter(e=>!e.excluded).map(e=>e.event).join(" or ");
    lines.push("  After "+operation+" settles as "+loss+", if "+[when.view,...when.path].join(".")+
      " finishes as "+JSON.stringify(when.literal)+", "+then.path.join(".")+" must be "+JSON.stringify(then.literal)+
      ". The finishing step must handle "+input+".");
  }
  for (const {state,event} of x.ignored??[])
    lines.push("  Includes "+event+" in "+state+" even though it has no active handler.");
  lines.push("  Includes completion on that step and after further retries. Fresh successful decisions and terminal reads only.",
    "  The proof alone does not establish that a loss or a completion occurs, or what the service recorded.");
  return lines;
}
