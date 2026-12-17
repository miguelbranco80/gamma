import {append,branches,wrap} from "./decision-rows.mjs";
import {checkedRemoteCoverage} from "./remote-rules.mjs";

// A queued caller can run between the decision and the return from
// dispatch. Separate checked step semantics from particular final commits.
export function remoteBranches(label,row) {
  const {claim:c,buffered}=row;
  if (!c.fifo?.decision) return branches(label,c);
  const lines=branches(label+" (before caller replay)",c);
  lines.push("      SQLite examples with two earlier "+c.fifo.possible[0]+" inputs");
  for (const {batch,state,outbox,timers} of buffered) {
    const [decision]=batch.order;
    const sample=["        "+decision.next.tag+" → commit "+state.tag];
    for (const id of batch.order.flatMap(x=>x.queued)) {
      const q=outbox.find(x=>x.attemptId===id);
      append(sample,q.kind+" "+q.status,"          ");
    }
    if (timers.length) append(sample,"active "+timers.map(x=>x.name).join(", "),"          ");
    else if (c.cells.some(x=>x.arm)) append(sample,"no active timer","          ");
    if (batch.inbox.length) append(sample,batch.inbox.length+" still buffered","          ");
    lines.push(...sample);
  }
  return lines;
}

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
    for (const row of group) {
      const {event,line,claim:c,reason}=row;
      const label="    "+event+" L"+line;
      if (!c) lines.push(label+" · open · "+reason);
      else lines.push(...remoteBranches(label+(c.fresh?" (fresh only)":""),row));
    }
  }
  return lines.flatMap(line=>wrap(line));
}
