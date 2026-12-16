// Collapse only repeated destination checks for the same public result.
// Every calculation and every extra admission premise stays on its own line.
// Unknown sites and concrete failures have separate reporting.
export function viewProofLines(views,label="") {
  const proved=views.safety?.checks.filter(x=>x.status==="proved")??[];
  const plain=proved.filter(({target,proof})=>target.kind==="validator" &&
    !proof.requiresStartGuards && !proof.replyEvents?.length);
  const sets=Map.groupBy(plain,x=>x.target.event);
  const groups=new Map();
  for (const [event,rows] of sets) if (rows.length>=5) {
    const n=new Set(rows.map(x=>x.target.from.split(".")[0])).size;
    const line=event+" · proved "+rows.length+" result checks across "+n+" state"+(n===1?"":"s")+
      " after fresh writes. Older snapshots need a separate check.";
    for (const row of rows) groups.set(row,row===rows[0]?line:"");
  }
  const lines=[];
  for (const row of proved) {
    const {target,proof}=row;
    if (groups.has(row)) {
      if (groups.get(row)) lines.push(label+groups.get(row));
      continue;
    }
    const uses=[proof.requiresStartGuards?"startup":"",proof.replyEvents?.length?"reply":""].filter(Boolean);
    const guards=uses.length?" with "+uses.join(" and ")+" guards enabled":"";
    const claim=target.kind==="validator"?"the result passes this type check":"the calculation is safe";
    lines.push(label+target.label+" (line "+target.line+") · "+claim+
      " on states saved by this build from a fresh start"+guards+".");
    if (proof.requiresStartGuards) {
      const sends=[...new Set(views.safety.startGuards.sites.map(s=>s.operation))];
      lines.push("  The proof uses launch rules for "+sends.join(", ")+".");
    }
    if (proof.replyEvents?.length)
      lines.push("  The proof uses the request and reply checks for "+proof.replyEvents.join(", ")+".");
  }
  if (views.status!=="failed" && proved.length<views.open) lines.push(label+"No confirmed view failure in "+
    (views.explored.reads+(views.withStartGuards?.reads??0)+(views.withReplyGuards?.reads??0))+
    " reads. Other calculations remain open."+(views.error?" "+views.error:""));
  if (views.safety?.checks.some(x=>x.status==="disagreement"))
    lines.push(label+"Replay contradicted a view proof. Treat the proof as invalid.");
  return lines;
}
