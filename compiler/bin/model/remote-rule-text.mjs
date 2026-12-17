import {append,branches,wrap} from "./decision-rows.mjs";
import {same} from "./load.mjs";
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

// Only combine substantial repetitions within one source handler. Keep
// every line number, guard scope, assignment, and relative handoff order.
// The replies still have separate solver checks and SQLite examples.
export function replyGroups(rows) {
  const groups=[];
  const key=({claim,mode})=>{
    if (!claim || claim.boundary?.emits || claim.fifo?.decision || claim.cells.some(x=>x.unknown.length)) return;
    const {event,...effects}=claim;
    return {operation:event.split("::")[0],effects,mode};
  };
  for (let i=0;i<rows.length;) {
    const row=rows[i], k=key(row);
    let j=i+1;
    while (k && j<rows.length && same(k,key(rows[j]))) j++;
    const events=rows.slice(i,j).map(x=>x.event);
    if (events.length>=3) {
      groups.push({row,events,label:k.operation+"::{"+events.map(x=>x.split("::")[1]).join(" | ")+"}"});
    } else {
      for (const item of rows.slice(i,j)) groups.push({row:item,events:[item.event],label:item.event});
    }
    i=j;
  }
  return groups;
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
    for (const {row,label:name} of replyGroups(group)) {
      const {line,claim:c,reason}=row;
      const label="    "+name+" L"+line;
      if (!c) lines.push(label+" · open · "+reason);
      else lines.push(...remoteBranches(label+(c.fresh?" (fresh only)":""),row));
    }
  }
  return lines.flatMap(line=>wrap(line));
}
