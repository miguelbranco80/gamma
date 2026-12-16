// A local cancellation can retire an already accepted write. Compare the
// interrupted dispatch with its durable status after restart. The test
// recipient lives outside the worker store and records ordinary calls.
import { methodOf, requireThat, same } from "./load.mjs";

const key = (a,w) => a?.attemptId===w.attemptId && a.claimGen===w.claimGen;
const owner = (a,w) => (a.instanceId ?? "sample")===w.instanceId;
const body = (a,w) => key(a,w) && a.kind===w.kind && a.readonly===false && same(a.payload,w.payload);

export function interruptedRow(db,restart) {
  if (restart?.cut!=="after-write") return;
  const w = restart.claim;
  const row = db.prepare(`SELECT instance_id AS instanceId, attempt_id AS attemptId, claim_gen AS claimGen,
    status, kind, readonly, payload_json AS payload FROM outbox WHERE instance_id=? AND attempt_id=?`)
    .get(w.instanceId,w.attemptId);
  requireThat(row,"Missing interrupted dispatch");
  return {...row,readonly:!!row.readonly,payload:JSON.parse(row.payload)};
}

function counted(c,w) {
  return c.saved.writes.find(x=>x.kind===methodOf(w.kind) && same(x.payload,w.payload))?.ordinary ?? 0;
}

// checkBodies independently checked all issued bodies, the adapter log
// and ordinary and deduplicating recipients before this join.
export function retiredWrites(cases) {
  const examples = [];
  for (const [caseIndex,c] of cases.entries()) {
    if (c.cut!=="after-write") continue;
    const w = c.interrupted, last = c.prefix.at(-1);
    const jobs = c.saved.work.filter(j=>owner(j,w) && key(j,w));
    const calls = counted(c,w);
    requireThat(w.instanceId===(c.instanceId ?? "sample") && w.kind===c.kind && w.readonly===false &&
      jobs.length===1 && body(jobs[0],w) && jobs[0].status==="Dispatched" &&
      owner(last,w) && body({...last,kind:last.send},w) && calls>0,"Interrupted write evidence disagrees");
    const before = cases.findIndex(x=>x.cut==="before-write" && x.machineDigest===c.machineDigest &&
      x.interrupted.instanceId===w.instanceId && body(x.interrupted,w) && counted(x,w)===calls-1);
    let example;
    for (const [outcomeIndex,o] of c.recovery.outcomes.entries()) {
      const row = o.interruptedRow;
      requireThat(row && owner(row,w) && body(row,w),"Different interrupted write on restart");
      if (row.status!=="Cancelled") continue;
      const events = o.trace.filter(t=>owner(t,w) && t.event && !t.deferred);
      requireThat(!events.some(t=>key(t.replyTo,w)) && !o.work.some(t=>owner(t,w) && key(t,w)),
        "Cancelled write has a committed reply or is still live");
      if (example) continue;
      const other = events.find(t=>t.replyTo && t.event.endsWith("::UncertainCrash") &&
        c.saved.work.some(j=>owner(j,w) && j.status==="Dispatched" && key(t.replyTo,j) &&
          t.event===j.kind+"::UncertainCrash"));
      example = {caseIndex,outcomeIndex,operation:w.kind,instanceId:w.instanceId,attemptId:w.attemptId,
        claimGen:w.claimGen,payload:w.payload,ordinary:calls,
        ...(before>=0 && {beforeCase:before}),
        ...(other && {other:{event:other.event,...other.replyTo}})};
    }
    if (example) examples.push(example);
  }
  return examples;
}

export function printRetiredWrites(r) {
  for (const x of r.retiredWrites?.slice(0,2) ?? []) {
    console.log("  The simulated recipient recorded "+x.operation+" #"+x.attemptId+
      " before the crash. After restart SQLite marked it Cancelled without handling its reply.");
    if (x.other) console.log("    Recovery handled "+x.other.event+" for #"+x.other.attemptId+".");
    if (x.beforeCase!==undefined) console.log("    A crash just before the write left the same worker rows and one fewer ordinary recipient record.");
  }
}
