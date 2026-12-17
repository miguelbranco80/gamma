import {branches,wrap} from "./decision-rows.mjs";
import {checkedRemoteCoverage} from "./remote-rules.mjs";

export function remoteLines(report,digest) {
  const coverage=checkedRemoteCoverage(report,digest);
  if (!coverage) {
    if (report?.digest===digest && report?.status==="unverified")
      return ["Remote reply decisions unverified · "+report.error];
    return [];
  }
  const {rows,totals}=coverage;
  const lines=["Remote reply decisions · "+totals.complete+" of "+totals.handlers+" explicit handlers checked."];
  if (totals.complete) {
    lines.push("  For matching replies that commit. input is the reply, saved the previous state, next the result.",
      "  Stays keep unlisted fields. Queued requests can still go undelivered.");
    if (rows.some(r=>r.claim?.fresh))
      lines.push("  Fresh only means created by this version, with no import, migration or earlier program.");
    if (rows.some(r=>r.claim?.boundary?.emits)) lines.push("  Emissions are sampled.");
    if (rows.some(r=>r.claim?.peer)) lines.push("  Local handoffs use a compiled peer. SQLite examples simulate the host verifier.");
  }
  for (const [state,group] of Map.groupBy(rows,x=>x.state)) {
    lines.push("  "+state);
    for (const {event,line,claim:c,reason} of group) {
      const label="    "+event+" L"+line;
      if (!c) lines.push(label+" · open · "+reason);
      else lines.push(...branches(label+(c.fresh?" (fresh only)":""),c));
    }
  }
  return lines.flatMap(line=>wrap(line));
}
