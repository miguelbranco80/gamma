import {prefixLines} from "./remote-prefix-text.mjs";
import {foldLines} from "./remote-fold-text.mjs";
import {canStay,exits,issued} from "./remote-commit-proof.mjs";
import {excludedAt} from "./remote-fifo-exclusions.mjs";
import {append,branches,wrap} from "./decision-rows.mjs";
import {testText} from "./event-rule-text.mjs";
import {same} from "./load.mjs";
import {checkedRemoteCoverage} from "./remote-rules.mjs";

function commitLines(row,compact) {
  const {claim,commit,fifoExclusions}=row;
  if (!commit) return [];
  if (commit.status!=="proved") return ["      Final FIFO effects open · "+commit.reason];
  if (commit.fold) return foldLines({claim,commit});
  const {possible}=claim.fifo;
  const lines=["      Proved at commit for any number of earlier "+possible.join(" and ")+" inputs"];
  // With a surviving request, alarm or passive caller, retain the
  // explicit inventory in both views. The short "all consumed" form
  // is only accurate when the receiver handles every kind itself.
  const concise=compact && commit.prefix && !commit.graph[0].passive &&
    !commit.prefix.sent && !claim.cells[0].arm;
  const values=commit.prefix?prefixLines(row,{compact:concise}):[];
  if (commit.valueLimit) lines.push("        Payload after replay open · "+commit.valueLimit);
  if (concise) return [...lines,...values];
  const add=x=>append(lines,x,"          ");
  for (const [i,c] of claim.cells.entries()) {
    const g=commit.graph[i], start=issued(c);
    const renew=g.routes.some(r=>r.renewal);
    const when=!g.scan?"no replay":renew?"no caller changes state":canStay(g)?"no caller enters a state":"empty inbox";
    lines.push("        "+c.to+" · "+when+" → commit "+c.to);
    if (!g.scan) add("all inputs stay buffered");
    else if (g.passive) {
      for (const caller of possible) {
        const action=g.passive.find(x=>x.caller===caller)?.action;
        add(caller+(action==="defer"?" inputs stay buffered":action==="ignore"?" inputs ignored":" inputs handled"));
      }
    } else if (canStay(g)) add("all inputs consumed");
    if (c.arm) add(c.arm.event+" active"+(commit.prefix?" (requires a representable due time)":""));
    if (renew) add("each re-entry replaces "+c.arm.event+" at the same due time");
    if (!c.entered) add("prior timers unchanged");
    if (!start.length) add("no new requests");
    for (const q of start) add(q.operation+" pending");
    for (const r of exits(g)) {
      if (excludedAt(fifoExclusions,i).includes(r.to)) continue;
      const first=canStay(g)?"first "+r.caller+" to enter "+r.to:"first "+r.caller;
      lines.push("        "+c.to+" · "+first+" → commit "+r.to);
      if (c.arm) add(c.arm.event+" cancelled");
      if (r.arm) add(r.arm.event+" active");
      for (const q of start) add("reply's "+q.operation+" cancelled");
      if (r.requests.length) add("only that caller queues "+r.requests.map(q=>q.operation).join(", ")+" (pending)");
      else add("no new requests survive");
      if (r.retain.length===possible.length) add("later inputs stay buffered");
      else if (!r.retain.length) add("later inputs ignored");
      else {
        add("later "+r.retain.join(", ")+" inputs stay buffered");
        add("later "+possible.filter(x=>!r.retain.includes(x)).join(", ")+" inputs ignored");
      }
    }
  }
  return [...lines,...values];
}

// A queued caller can run between the decision and the return from
// dispatch. Separate checked step semantics from particular final commits.
export function remoteBranches(label,row,{compact=false,callers=[]}={}) {
  const {claim:c,buffered}=row;
  const lines=branches(label+(c.fifo?.decision?" (before caller replay)":""),c);
  for (const {field,value} of c.fresh?.pending??[])
    lines.push("      On fresh instances a matching reply requires "+testText({left:field,op:"==",literal:value})+".");
  const admission=c.fresh?.admission;
  if (admission) {
    const rules=admission.rules.map(r=>r.name+" (L"+r.line+")").join(", ");
    lines.push("      Fresh runs check "+rules+" on this exchange.");
    for (const x of admission.blocked)
      lines.push("        This reply cannot take exit "+(x.index+1)+" (L"+x.line+") to "+x.to+
        (x.sends.length?" with "+x.sends.join(", "):"")+".");
  }
  if (!c.fifo?.decision) return lines;
  if (row.fifoExclusions) {
    const tags=row.fifoExclusions.destinations.join(" or ");
    const clock=row.fifoExclusions.clock;
    lines.push(clock?"      Fresh starts only · replay buffered inputs in order at the reply's clock.":
      "      Fresh starts only · earlier callers cannot enter "+tags+" during this reply.");
    lines.push("      Excludes migration, restored or imported state and earlier releases.");
    for (const {rule,excluded,i,update} of clock?.steps??[]) {
      const from=rule.state+(clock.steps.some(s=>s.i!==i && s.rule.state===rule.state)?" (L"+c.cells[i].line+")":"");
      const shown=compact && callers.some(c=>same(c,rule));
      if (update) lines.push("      In "+from+", apply "+rule.event+" to the latest saved values. "+
        update.varying.join(", ")+" can be reassigned before the next caller. For the same input, successful decisions choose the same branch.");
      else lines.push(shown?"      Apply "+rule.state+" + "+rule.event+" with the saved values from this reply.":
        "      In "+from+", saved is the reply's result. Each earlier "+rule.event+" supplies input.");
      if (excluded.length) lines.push("      Replay from "+from+" cannot enter "+excluded.join(" or ")+".");
      if (shown) continue;
      const cells=rule.cells.filter(c=>!excluded.includes(c.to));
      const visible=cells.length===1?[{...cells[0],condition:undefined}]:cells;
      lines.push(...branches(rule.event,{cells:visible}).map(x=>"        "+x));
    }
  }
  lines.push(...commitLines(row,compact));
  const mixed=!!c.fifo.mixed;
  if (buffered.some(t=>t.recovery))
    lines.push("      Recovered a dispatched write after restart. Request statuses are at commit, before the next handoff.");
  if (compact && row.commit?.status==="proved" && (row.commit.fold || row.commit.prefix || row.fifoExclusions?.clock))
    return lines;
  lines.push(mixed?"      SQLite examples with earlier callers in arrival order":
    "      SQLite examples with two earlier "+c.fifo.possible[0]+" inputs");
  for (const {batch,state,outbox,timers} of buffered) {
    const [decision]=batch.order;
    const order=mixed?batch.before.map(x=>x.kind).join(" then ")+" · ":"";
    const sample=["        "+order+decision.next.tag+" → commit "+state.tag];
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
