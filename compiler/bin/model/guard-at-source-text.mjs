// Keep proof of a blocked launch distinct from an example rejection.
export function guardLines(result,short=false) {
  if (!result) return [];
  if (result.status==="disagreement") return short ? [] : ["Guard check disagreement. "+result.error];
  const lines=[], name=x=>x.operation+(x.reply?"::"+x.reply:"");
  for (const row of result.refusedReplies?.examples??[]) {
    const {call,state,replies,timeout}=row;
    const body=JSON.stringify(call.payload??{});
    const detail=body.length<=44 ? " "+body : " in "+state;
    lines.push("No ordinary reply can pass the checks for one "+call.kind+" request"+detail+".");
    const tried=replies.map(r=>r.answer.tag).join(replies.length===2?" and ":", ");
    lines.push("SQLite refused "+tried+"."+(timeout ?
      " In a separate run, TimedOut left the instance in "+timeout.state+"." : " Other ways to progress may remain."));
    if (short) break;
    for (const r of replies)
      lines.push("  "+r.answer.tag+" failed "+r.rule.name+" (line "+r.rule.line+"). The request remained dispatched.");
  }
  if (result.status!=="analyzed")
    return short ? lines : [...lines,"Guard check "+result.status+". "+result.error];
  const {checks,blockedStart,examples}=result;
  if (blockedStart) lines.push("Cannot start. Every launch needs "+blockedStart+" and no generated request for it can pass its guard.");
  for (const example of examples) {
    const x=example.blocked;
    if (!x || (blockedStart && x.operation!==blockedStart)) continue;
    lines.push("SQLite refused a launch at "+x.name+" (line "+x.line+"). No state or request was saved.");
    if (!short) lines.push("  Tried "+JSON.stringify(example.input.init).slice(0,180)+" at "+example.input.atMs+" ms.");
    if (short) break;
  }
  for (const x of checks) if (x.status==="none" && (x.reply || x.operation!==blockedStart))
    lines.push(name(x)+" · no typed "+(x.reply?"reply on an admitted request":"request from these sends")+" can pass the guard.");
  if (!short && checks.length) {
    const proved=checks.filter(x=>x.status==="all"), open=checks.filter(x=>x.status==="open");
    if (proved.length) lines.push("Guards accept all typed values from these sends · "+proved.map(name).join(", ")+".");
    for (const x of open) lines.push("Guard still open at "+name(x)+". "+x.reason+".");
    lines.push("  Assumes a fresh instance and successful evaluation. Replies require an admitted request. A send may be unreachable.");
  }
  return lines;
}
